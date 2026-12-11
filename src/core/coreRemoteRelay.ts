/**
 * What may pass between two pages linked across computers, and nothing else.
 *
 * Two people on two computers each run their own engine on their own copy of
 * a patch. Their pages are joined by a data channel (`coreRemote.ts`), and
 * this module is the gate on it. Only these lines travel, one per message:
 *
 *     hello 1                                  the link's version, said first
 *     stamped <stamp> [<about>] [<from>] <op>  an edit of the patch, as `sync` says it
 *     layout stamped <...>                     an edit of the layout
 *     synced                                   the history so far has been sent
 *     here <fields>                            who they are and where their pointer is
 *     missing <hash>                           they lack the bytes of a blob the patch names
 *     blob <hash> <size> <offset> <base64>     a piece of bytes they asked for
 *     refused <stamp> host-only                an edit of ours their engine was not given: only they may make it
 *     bye                                      they leave
 *
 * Everything from the other page is read as said by a stranger. A line is
 * parsed word by word against the grammar of the core (`oj-core/src/sync.rs`,
 * `oj-core/src/text.rs`); what goes on to the engine is written again from
 * what was parsed, never the line as it came. A line of any other shape, a
 * request the engine knows (`stop`, `audio mute`, `inside ...`, `keep ...`,
 * an op without a stamp), a line too long, or one with a control character,
 * is dropped and counted. Among those requests are `make <node>`, the press
 * that runs the jobs downstream of a node, which may cost this side's plan,
 * and `live <node> on|off`, the latch that has the engine press a node by
 * itself: only this side's person presses or latches, never the other page
 * (`core/README.md`, Jobs).
 *
 * Pure: no socket, no channel, no store. `coreRemote.ts` keeps the rates and
 * the byte counts; this module says what a line is.
 */

import { parsePresence, presenceFields } from './corePresence';
import type { PeerPresence } from '../collab/types';
import { printOp, words, type CoreDoc, type CoreOp, type Kind } from './protocol';

/** The version of the link between two pages, said in `hello`. */
export const LINK_VERSION = 1;

/** The limits of one message from the other page, in bytes. */
export const LIMITS = {
    /** An edit: a long text constant fits (a prompt, a note), a flood does not. */
    edit: 64 * 1024,
    /** Presence: the engine's own limit for `here`. */
    here: 1024,
    /** The raw bytes of one `blob` piece. Its base64 is a third longer. */
    piece: 96 * 1024,
    /** Any message at all, a piece with its words included. */
    message: 160 * 1024,
    /** The bytes of one blob: the engine's own limit. */
    blob: 256 * 1024 * 1024,
    /** Stamps in one list of an edit (the additions a `del` removes, say). */
    stamps: 4096,
} as const;

/** Why a message from the other page was dropped. */
export type DropReason =
    /** Not text, or a word the link does not carry: a request to the engine, say. */
    | 'not-allowed'
    /** A word the link carries, with words after it that do not read. */
    | 'malformed'
    /** Longer than its kind of message may be. */
    | 'too-long'
    /** A new line or another control character, which could start a second request. */
    | 'control'
    /** More than the link takes in a second (`coreRemote.ts`). */
    | 'rate'
    /** Bytes this side never asked for, or more than a session takes (`coreRemote.ts`). */
    | 'blob'
    /** An edit whose stamp was seen before with another op: someone wrote a stamp that is not theirs. */
    | 'stamp'
    /** An edit or a piece of a sample that passed the link and that this side's engine refused (`coreRemote.ts`). */
    | 'refused'
    /** An edit only this side's person may make (`hostOnly`): it touches a node that runs a worker here, or could come to. */
    | 'host-only';

/** A stamp of the core: `<time>.<count>@<peer>`. */
export interface Stamp {
    time: string;
    count: string;
    peer: string;
}

/** An edit as `sync` says it, read word by word. */
export interface StampedEdit {
    stamp: Stamp;
    /** The additions a `del` removes, or the node a value or wire is about. */
    about: Stamp[] | null;
    /** For `wire`, the additions of the node it comes from. */
    from: Stamp[] | null;
    op: CoreOp;
}

/** A message the link carries, parsed. */
export type PeerMessage =
    | { type: 'hello'; version: number }
    | { type: 'edit'; layout: boolean; edit: StampedEdit }
    | { type: 'synced' }
    | { type: 'here'; presence: PeerPresence }
    | { type: 'missing'; hash: string }
    /** Their engine was not given an edit of ours with this stamp: only they may make it. */
    | { type: 'refused'; stamp: Stamp; why: 'host-only' }
    | { type: 'blob'; hash: string; size: number; offset: number; bytes: Uint8Array }
    | { type: 'bye' };

/** What a message from the other page is. */
export type PeerReading = { ok: true; message: PeerMessage } | { ok: false; reason: DropReason };

const NAME = /^[A-Za-z0-9_.-]+$/;
const HASH = /^[0-9a-f]{64}$/;
const DIGITS = /^[0-9]{1,20}$/;
/** A number as `f32::from_str` reads it, with no `inf` or `NaN`. */
const NUMBER = /^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/;
const F32_MAX = 3.4028235e38;
const U64_MAX = 18446744073709551615n;
const U32_MAX = 4294967295;

function drop(reason: DropReason): PeerReading {
    return { ok: false, reason };
}

/** Whether a text holds a character that is not to be passed on: a control character, a new line among them. */
function hasControl(text: string): boolean {
    // Tab is a space between words; every other C0 and C1 character, and DEL, is refused.
    // eslint-disable-next-line no-control-regex
    return /[\u0000-\u0008\u000a-\u001f\u007f-\u009f\u2028\u2029]/.test(text);
}

/** The length of a text as the engine counts it: UTF-8 bytes. */
function bytes(text: string): number {
    return new TextEncoder().encode(text).length;
}

/** Read a stamp, or null when it is not one. */
export function parseStamp(word: string): Stamp | null {
    const at = word.indexOf('@');
    if (at <= 0) return null;
    const clock = word.slice(0, at);
    const peer = word.slice(at + 1);
    const dot = clock.indexOf('.');
    if (dot <= 0) return null;
    const time = clock.slice(0, dot);
    const count = clock.slice(dot + 1);
    if (!DIGITS.test(time) || !DIGITS.test(count) || !NAME.test(peer)) return null;
    if (BigInt(time) > U64_MAX || Number(count) > U32_MAX) return null;
    // Written again as the engine writes it: no leading zeros.
    return { time: BigInt(time).toString(), count: String(Number(count)), peer };
}

/** A stamp as one word, as the engine writes it. */
export function printStamp(stamp: Stamp): string {
    return `${stamp.time}.${stamp.count}@${stamp.peer}`;
}

function parseList(word: string): Stamp[] | null {
    if (word === '-') return [];
    const parts = word.split(',');
    if (parts.length > LIMITS.stamps) return null;
    const stamps: Stamp[] = [];
    for (const part of parts) {
        const stamp = parseStamp(part);
        if (!stamp) return null;
        stamps.push(stamp);
    }
    return stamps;
}

function printList(list: Stamp[]): string {
    return list.length ? list.map(printStamp).join(',') : '-';
}

/** Whether one word is a constant the core reads, as `Const::parse` does. */
export function isConstant(word: string): boolean {
    if (word.startsWith('blob:')) {
        const rest = word.slice('blob:'.length);
        const colon = rest.indexOf(':');
        const hex = colon < 0 ? rest : rest.slice(0, colon);
        const name = colon < 0 ? '' : rest.slice(colon + 1);
        return HASH.test(hex) && (colon < 0 || NAME.test(name));
    }
    if (word.startsWith('"')) {
        if (word.length < 2 || !word.endsWith('"')) return false;
        const inner = word.slice(1, -1);
        for (let i = 0; i < inner.length; i++) {
            const c = inner[i];
            if (c === '"') return false;
            if (c === '\\') {
                const next = inner[++i];
                if (next !== '"' && next !== '\\' && next !== 'n') return false;
            }
        }
        return true;
    }
    if (word.includes('#')) return false;
    const finite = (part: string) => NUMBER.test(part) && Math.abs(Number(part)) <= F32_MAX;
    if (word.includes(',')) {
        const parts = word.split(',');
        return (parts.length === 3 || parts.length === 4) && parts.every(finite);
    }
    return finite(word);
}

function isRef(word: string): boolean {
    const dot = word.lastIndexOf('.');
    return dot > 0 && dot < word.length - 1 && NAME.test(word.slice(0, dot)) && NAME.test(word.slice(dot + 1));
}

/**
 * Read an op strictly, as `Op::parse` in the core does: names are letters,
 * digits, `_`, `-` and `.`, and every value is one constant. Null when it is
 * not an op the core takes.
 */
export function parseStrictOp(w: string[]): CoreOp | null {
    switch (w[0]) {
        case 'node': {
            if (w.length < 3 || !NAME.test(w[1]!) || !NAME.test(w[2]!)) return null;
            const sets: Array<[string, string]> = [];
            for (const word of w.slice(3)) {
                const eq = word.indexOf('=');
                if (eq <= 0) return null;
                const port = word.slice(0, eq);
                const value = word.slice(eq + 1);
                if (!NAME.test(port) || !isConstant(value)) return null;
                sets.push([port, value]);
            }
            return { op: 'node', id: w[1]!, kind: w[2]!, sets };
        }
        case 'del':
            return w.length === 2 && NAME.test(w[1]!) ? { op: 'del', id: w[1]! } : null;
        case 'wire':
            return w.length === 4 && w[2] === '->' && isRef(w[1]!) && isRef(w[3]!) ? { op: 'wire', from: w[1]!, to: w[3]! } : null;
        case 'unwire':
            return w.length === 2 && isRef(w[1]!) ? { op: 'unwire', to: w[1]! } : null;
        case 'set':
            return w.length === 3 && isRef(w[1]!) && isConstant(w[2]!) ? { op: 'set', ref: w[1]!, value: w[2]! } : null;
        case 'unset':
            return w.length === 2 && isRef(w[1]!) ? { op: 'unset', ref: w[1]! } : null;
        case 'kind':
            return w.length === 3 && NAME.test(w[1]!) && NAME.test(w[2]!) ? { op: 'kind', id: w[1]!, kind: w[2]! } : null;
        default:
            return null;
    }
}

/** How many lists of stamps come before each op (`Stamped::parse` in the core). */
const LISTS: Record<CoreOp['op'], number> = { node: 0, del: 1, set: 1, unset: 1, unwire: 1, kind: 1, wire: 2 };

/** Read the part of a `stamped` line after the word: `<stamp> [<about>] [<from>] <op>`. Null when it does not read. */
export function parseStamped(text: string): StampedEdit | null {
    if (hasControl(text)) return null;
    const w = words(text);
    if (w.length < 2) return null;
    const stamp = parseStamp(w[0]!);
    if (!stamp) return null;
    const head = w.findIndex((word, i) => i > 0 && Object.hasOwn(LISTS, word));
    if (head < 1) return null;
    const lists = LISTS[w[head] as CoreOp['op']];
    if (head !== 1 + lists) return null;
    const op = parseStrictOp(w.slice(head));
    if (!op) return null;
    const about = lists >= 1 ? parseList(w[1]!) : null;
    const from = lists >= 2 ? parseList(w[2]!) : null;
    if (lists >= 1 && !about) return null;
    if (lists >= 2 && !from) return null;
    return { stamp, about, from, op };
}

/** Write an edit as the core reads it, from what was parsed. */
export function printStamped(edit: StampedEdit): string {
    const parts = [printStamp(edit.stamp)];
    if (edit.about) parts.push(printList(edit.about));
    if (edit.from) parts.push(printList(edit.from));
    parts.push(printOp(edit.op));
    return parts.join(' ');
}

/** The stamp of an edit as one word: the key the link tells edits apart by. */
export function stampKey(edit: StampedEdit): string {
    return printStamp(edit.stamp);
}

/** Strict base64, as the engine writes it. Null when it is not. */
export function fromBase64(text: string): Uint8Array | null {
    if (text.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(text)) return null;
    try {
        const binary = atob(text);
        const out = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

/** Base64 of some bytes. */
export function toBase64(data: Uint8Array): string {
    let binary = '';
    for (let i = 0; i < data.length; i += 0x8000) binary += String.fromCharCode(...data.subarray(i, i + 0x8000));
    return btoa(binary);
}

function whole(word: string | undefined, most: number): number | null {
    if (word === undefined || !/^[0-9]{1,12}$/.test(word)) return null;
    const n = Number(word);
    return n <= most ? n : null;
}

/**
 * Read one message from the other page. The only door through which what the
 * other page says reaches this one: a message is one of the shapes above, or
 * it is dropped with the reason.
 */
export function readPeerMessage(raw: unknown, now = Date.now()): PeerReading {
    if (typeof raw !== 'string') return drop('not-allowed');
    if (raw.length > LIMITS.message || bytes(raw) > LIMITS.message) return drop('too-long');
    if (hasControl(raw)) return drop('control');
    const gap = raw.indexOf(' ');
    const head = gap < 0 ? raw : raw.slice(0, gap);
    const rest = gap < 0 ? '' : raw.slice(gap + 1);
    switch (head) {
        case 'hello': {
            const version = whole(rest, 1_000_000);
            return version === null ? drop('malformed') : { ok: true, message: { type: 'hello', version } };
        }
        case 'synced':
            return rest ? drop('malformed') : { ok: true, message: { type: 'synced' } };
        case 'bye':
            return rest ? drop('malformed') : { ok: true, message: { type: 'bye' } };
        case 'stamped':
        case 'layout': {
            let text = rest;
            const layout = head === 'layout';
            if (layout) {
                if (!rest.startsWith('stamped ')) return drop('not-allowed');
                text = rest.slice('stamped '.length);
            }
            if (bytes(text) > LIMITS.edit) return drop('too-long');
            const edit = parseStamped(text);
            return edit ? { ok: true, message: { type: 'edit', layout, edit } } : drop('malformed');
        }
        case 'here': {
            if (bytes(rest) > LIMITS.here) return drop('too-long');
            // Read as a stranger's: a name of one line, a colour as #rrggbb, numbers and words only.
            const presence = parsePresence('remote', rest, now);
            return { ok: true, message: { type: 'here', presence: { ...presence, remote: true } } };
        }
        case 'missing':
            return HASH.test(rest) ? { ok: true, message: { type: 'missing', hash: rest } } : drop('malformed');
        case 'refused': {
            const w = rest.split(' ');
            const stamp = w.length === 2 && w[1] === 'host-only' ? parseStamp(w[0]!) : null;
            return stamp ? { ok: true, message: { type: 'refused', stamp, why: 'host-only' } } : drop('malformed');
        }
        case 'blob': {
            const w = rest.split(' ');
            if (w.length !== 4 || !HASH.test(w[0]!)) return drop('malformed');
            const size = whole(w[1], LIMITS.blob);
            const offset = whole(w[2], LIMITS.blob);
            if (size === null || offset === null) return drop('malformed');
            const data = fromBase64(w[3]!);
            if (!data) return drop('malformed');
            if (data.length > LIMITS.piece) return drop('too-long');
            if (offset + data.length > size || (data.length === 0 && size > 0)) return drop('malformed');
            return { ok: true, message: { type: 'blob', hash: w[0]!, size, offset, bytes: data } };
        }
        default:
            return drop('not-allowed');
    }
}

/** A message as the link sends it to the other page. */
export function printPeerMessage(message: PeerMessage): string {
    switch (message.type) {
        case 'hello':
            return `hello ${message.version}`;
        case 'synced':
            return 'synced';
        case 'bye':
            return 'bye';
        case 'edit':
            return `${message.layout ? 'layout ' : ''}stamped ${printStamped(message.edit)}`;
        case 'here':
            return `here ${presenceFields(message.presence)}`;
        case 'missing':
            return `missing ${message.hash}`;
        case 'refused':
            return `refused ${printStamp(message.stamp)} ${message.why}`;
        case 'blob':
            return `blob ${message.hash} ${message.size} ${message.offset} ${toBase64(message.bytes)}`;
    }
}

/**
 * The line to say to this side's engine for a message from the other page,
 * written from the parsed form; null for a message that is the link's own
 * business (`hello`, `synced`, `missing`, `refused`, `bye`), which never reaches the
 * engine as it came. Presence goes on marked `remote=yes`.
 */
export function engineLine(message: PeerMessage): string | null {
    switch (message.type) {
        case 'edit':
            return `${message.layout ? 'layout ' : ''}merge ${printStamped(message.edit)}`;
        case 'here':
            return `here ${presenceFields(message.presence, { remote: true })}`;
        case 'blob':
            return `blob ${message.hash} ${message.size} ${message.offset} ${toBase64(message.bytes)}`;
        default:
            return null;
    }
}

/** The kind an edit brings into the patch (`node <id> <kind>`, `kind <id> <kind>`), or null. */
export function kindBrought(edit: StampedEdit): string | null {
    return edit.op.op === 'node' || edit.op.op === 'kind' ? edit.op.kind : null;
}

/**
 * Whether a kind may come into this patch from an edit made on another
 * computer: it is shipped with Openjammer, or this patch pins it (the engine
 * says both in `kinds`, as `"shipped"` and `"pinned"`). A kind this engine
 * does not list, or lists without saying either, is not: an engine too old
 * to say is read the strict way.
 */
export function kindTrusted(kind: string, kinds: ReadonlyMap<string, Kind>): boolean {
    const found = kinds.get(kind);
    return found?.shipped === true || found?.pinned === true;
}

/**
 * Whether a node of this kind runs a worker: a program of its own, which may
 * reach the network, read the host's keys and spend the host's subscription
 * (`kinds` says `"worker"`). A kind made of a patch runs one when a node
 * inside it does, at any depth; one whose inside was not read is taken to
 * (the strict way), unless no kind this engine lists runs one: the engine in
 * a page has none, and its insides cannot be asked for there. A kind this
 * engine does not list runs nothing here.
 */
export function runsWorker(kind: string, view: PatchView, seen = new Set<string>()): boolean {
    const found = view.kinds.get(kind);
    if (!found) return false;
    if (found.worker) return true;
    if (!found.patch || seen.has(kind)) return false;
    seen.add(kind);
    const inside = view.insides.get(kind);
    if (!inside) return [...view.kinds.values()].some((listed) => listed.worker);
    for (const node of inside.patch.nodes.values()) if (runsWorker(node.kind, view, seen)) return true;
    return false;
}

/** This engine's patch as the link reads it to judge an edit from the other computer. */
export interface PatchView {
    patch: CoreDoc;
    kinds: ReadonlyMap<string, Kind>;
    /** The patch inside each kind made of a patch, as read so far (`CoreSession.insides`). */
    insides: ReadonlyMap<string, { patch: CoreDoc }>;
}

/**
 * Why an edit from the other computer is kept from this engine for good:
 * - `worker`: it adds a node that runs a worker, gives a node such a kind, or
 *   sets, wires into, unwires, swaps or re-adds such a node. Only the person
 *   whose computer runs it may: its inputs choose where it connects and what
 *   it spends. The other page is told.
 * - `dormant`: it writes an input that has no effect now and could take one
 *   later: on a node not in this patch (a `set` names the additions of its
 *   node, and takes effect if one of them comes, a worker among them), or on
 *   a port the node's kind does not have, a new node's values among them (it
 *   would take effect if the node became a kind that has it).
 */
export type HostOnly = 'worker' | 'dormant';

/** The node an op is about, and the input it writes (null for the node as a whole). */
export function opTarget(op: CoreOp): { id: string; port: string | null } | null {
    const split = (ref: string) => ({ id: ref.slice(0, ref.lastIndexOf('.')), port: ref.slice(ref.lastIndexOf('.') + 1) });
    switch (op.op) {
        case 'node':
        case 'kind':
            return { id: op.id, port: null };
        case 'set':
        case 'unset':
            return split(op.ref);
        case 'wire':
        case 'unwire':
            return split(op.to);
        case 'del':
            return null;
    }
}

/**
 * Whether an edit from the other computer is the host's alone (see
 * {@link HostOnly}), judged on this engine's patch as it is now; null when it
 * may pass. A `del` always may, and so may the layout, which is drawn and not
 * run. A wire FROM a worker's output may: it changes what reads the picture,
 * not what makes it.
 */
export function hostOnly(message: Extract<PeerMessage, { type: 'edit' }>, view: PatchView): HostOnly | null {
    if (message.layout) return null;
    const op = message.edit.op;
    const target = opTarget(op);
    if (!target) return null;
    const brought = kindBrought(message.edit);
    if (brought !== null && runsWorker(brought, view)) return 'worker';
    const node = view.patch.nodes.get(target.id);
    if (node && runsWorker(node.kind, view)) return 'worker';
    if (op.op !== 'node' && !node) return 'dormant';
    // A value on a port the kind lacks (a kind this engine does not list is not judged so).
    const kind = view.kinds.get(op.op === 'node' ? op.kind : node!.kind);
    const ports = op.op === 'node' ? op.sets.map(([port]) => port) : target.port === null ? [] : [target.port];
    if (kind && ports.some((name) => !kind.in.some((port) => port.name === name))) return 'dormant';
    return null;
}

/** The kind a remote edit needs let through first, or null when it may pass now. */
export function heldKind(
    message: Extract<PeerMessage, { type: 'edit' }>,
    kinds: ReadonlyMap<string, Kind>,
    options: { hold: boolean; allowed: ReadonlySet<string> },
): string | null {
    // The layout is never run: its kinds (`place`, `draw.*`) are drawn, not loaded.
    if (!options.hold || message.layout) return null;
    const kind = kindBrought(message.edit);
    if (kind === null || options.allowed.has(kind) || kindTrusted(kind, kinds)) return null;
    return kind;
}
