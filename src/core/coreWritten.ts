/**
 * Written kinds on the page: a kind `made.<name>` whose folder beside the
 * patch holds `kind.oj` and `kind.sig`, a program `oj` compiles itself
 * (`core/README.md`, "A kind written in kind.sig"). It runs only once the
 * person allowed that exact version. The engine's `kinds` answer says so of
 * each (`"written":true,"allowed":…`), and its lines say the rest:
 *
 * - `problem kind 'made.x' did not compile: kind.sig line L, column C: why`
 *   when a version does not build (said once, to every client);
 * - `failed node 'n' waits: kind 'made.x' was written …` when a node waits
 *   for a version that builds to be allowed, `… waits: kind 'made.x' did not
 *   compile: …` when it waits for one that builds;
 * - `failed node 'n' was silenced: it ran for longer than …` (or needs more
 *   memory, or its kind failed): stopped for good, at run time;
 * - `allowed made.x` once the person allowed it (the kinds are read again).
 *
 * This module reads those lines (pure), keeps what they said per kind and per
 * node (`useCoreWritten`), and lets a node on screen say its own build
 * failure, so no toast says it again (`claimBuild`, beside `claimFailures`
 * in `corePictures.ts`).
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import { parseOp, type CoreOp, type Kind } from './protocol';

/** How a written kind's id starts (`WRITTEN_PREFIX` in `core/oj/src/kinds.rs`). */
export const WRITTEN_PREFIX = 'made.';

/** Whether a kind is a written one, as the engine's `kinds` answer says it. */
export function isWritten(kind: Pick<Kind, 'written'> | undefined): boolean {
    return kind?.written === true;
}

/** A version that does not build, as the compiler said it. */
export interface BuildError {
    /** The compiler's whole sentence: `kind.sig line 3, column 12: there is no 'cutof': …`. */
    text: string;
    /** 1-based, when the sentence names a place in `kind.sig`. */
    line?: number;
    column?: number;
    /** The sentence after the place. */
    why: string;
}

const DID_NOT_COMPILE = /^kind '([^']+)' did not compile: ([\s\S]*)$/;
const PLACE = /^kind\.sig line (\d+), column (\d+): ([\s\S]*)$/;

/** The compiler's sentence, with its place in `kind.sig` when it names one. */
export function buildError(text: string): BuildError {
    const said = text.trim();
    const place = PLACE.exec(said);
    if (!place) return { text: said, why: said };
    return { text: said, line: Number(place[1]), column: Number(place[2]), why: place[3]!.trim() };
}

/** A `problem` line's rest that says a written kind does not build: the kind and why. */
export function problemOf(rest: string): { kind: string; error: BuildError } | null {
    const found = DID_NOT_COMPILE.exec(rest.trim());
    if (!found || !found[1]!.startsWith(WRITTEN_PREFIX)) return null;
    return { kind: found[1]!, error: buildError(found[2]!) };
}

/** What a `failed` line's rest says of a node of a written kind. */
export type WrittenFailure =
    | { node: string; what: 'waits'; kind: string }
    | { node: string; what: 'broken'; kind: string; error: BuildError }
    | { node: string; what: 'stopped'; reason: string };

/**
 * Read a `failed` line's rest: a node that waits for its written kind to be
 * allowed, one whose kind does not build, or any node stopped at run time
 * (a time or memory limit, a trap). Null for anything else (a job's failure).
 */
export function failureOf(rest: string): WrittenFailure | null {
    const waits = /^node '([^']+)' waits: kind '([^']+)' (.*)$/s.exec(rest);
    if (waits && waits[2]!.startsWith(WRITTEN_PREFIX)) {
        const [, node, kind, said] = waits as unknown as [string, string, string, string];
        const broken = /^did not compile: ([\s\S]*)$/.exec(said);
        if (broken) return { node, what: 'broken', kind, error: buildError(broken[1]!) };
        if (said.startsWith('was written')) return { node, what: 'waits', kind };
        return null;
    }
    const silenced = /^node '([^']+)' was silenced: (.*)$/s.exec(rest);
    if (silenced) return { node: silenced[1]!, what: 'stopped', reason: silenced[2]!.trim() };
    return null;
}

// ---- who says a build failure ---------------------------------------------------------

/** Kinds whose build failure something on screen says itself (a node of it, or the agent's tool waiting for it). */
const SAYS_ITS_BUILD = new Map<string, number>();

/** Say a kind's build failures here: call the returned function when it leaves. */
export function claimBuild(kind: string): () => void {
    SAYS_ITS_BUILD.set(kind, (SAYS_ITS_BUILD.get(kind) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const left = (SAYS_ITS_BUILD.get(kind) ?? 1) - 1;
        if (left > 0) SAYS_ITS_BUILD.set(kind, left);
        else SAYS_ITS_BUILD.delete(kind);
    };
}

/** Nodes on screen that say their own stop at run time (the Stopped pill). */
const SAYS_ITS_STOP = new Map<string, number>();

/** Say a node's stop at run time here: call the returned function when it leaves. */
export function claimStop(node: string): () => void {
    SAYS_ITS_STOP.set(node, (SAYS_ITS_STOP.get(node) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const left = (SAYS_ITS_STOP.get(node) ?? 1) - 1;
        if (left > 0) SAYS_ITS_STOP.set(node, left);
        else SAYS_ITS_STOP.delete(node);
    };
}

/**
 * Whether a `failed` line is one a node on screen says itself: its written
 * kind waits or does not build (the node shows Allow, or "Doesn't build", or
 * nothing outside the app), or it was stopped at run time (Stopped).
 */
export function failureClaimed(failed: string): boolean {
    const found = failureOf(failed);
    if (!found) return false;
    return found.what === 'stopped' ? SAYS_ITS_STOP.has(found.node) : SAYS_ITS_BUILD.has(found.kind);
}

/** Whether a `problem` line is a build failure something on screen says itself (`CoreStatusHost` then shows no toast). */
export function buildClaimed(problem: string): boolean {
    const found = problemOf(problem);
    return found !== null && SAYS_ITS_BUILD.has(found.kind);
}

// ---- what the engine says now ----------------------------------------------------------

/**
 * The hash a served engine's `kinds` answer gives of a written kind's
 * version (`"texts"`): SHA-256 of its `kind.oj`, a NUL and its `kind.sig`,
 * in hex. Neither text may hold a NUL (`text_ok` in the desktop app's
 * `write.rs`), so no two pairs share it.
 */
export async function textsHash(ports: string, source: string): Promise<string> {
    const bytes = new TextEncoder().encode(`${ports}\0${source}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export interface CoreWrittenState {
    /** By kind: the version on disk does not build, and why. */
    broken: ReadonlyMap<string, BuildError>;
    /** Kinds a node said waits for this version to be allowed (newer than the kinds answer). */
    waiting: ReadonlySet<string>;
    /** By node (`w`, or `g/w` inside a group): stopped at run time, and why. */
    stopped: ReadonlyMap<string, string>;
    /** The node whose source is shown in place of its face, if any. */
    source: string | null;
}

const empty = (): CoreWrittenState => ({ broken: new Map(), waiting: new Set(), stopped: new Map(), source: null });

export const useCoreWritten = create<CoreWrittenState>(() => empty());

/** Start over: nothing is known of any written kind or node. */
export function resetCoreWritten(): void {
    WRITES.clear();
    HEARD.clear();
    useCoreWritten.setState(empty());
}

/**
 * Writes from this page, by kind: how many began. A verdict heard on a kind
 * (a line or a `kinds` answer) is marked with the count it was heard at, so
 * a write that ends clears only what was heard before it began: the engine
 * may say the new version's verdict before the app says the write is done.
 * A `kinds` answer also says which version its verdict is of (`"texts"`):
 * one heard during the write is kept only when it is of the version written.
 * A line names no version, so one heard during the write is kept.
 */
const WRITES = new Map<string, number>();
const HEARD = new Map<string, { turn: number; texts?: string }>();

/** A write of `kind` from this page begins: give what it returns to {@link wroteKind} once the app says it is done. */
export function beginWrite(kind: string): number {
    const turn = (WRITES.get(kind) ?? 0) + 1;
    WRITES.set(kind, turn);
    return turn;
}

function heardOf(kind: string, texts?: string): void {
    HEARD.set(kind, { turn: WRITES.get(kind) ?? 0, texts });
}

function without<K, V>(map: ReadonlyMap<K, V>, keys: Iterable<K>): ReadonlyMap<K, V> {
    let out: Map<K, V> | null = null;
    for (const key of keys) {
        if (!(out ?? map).has(key)) continue;
        out ??= new Map(map);
        out.delete(key);
    }
    return out ?? map;
}

function withoutOne<K>(set: ReadonlySet<K>, key: K): ReadonlySet<K> {
    if (!set.has(key)) return set;
    const out = new Set(set);
    out.delete(key);
    return out;
}

function withOne<K, V>(map: ReadonlyMap<K, V>, key: K, value: V): ReadonlyMap<K, V> {
    return new Map(map).set(key, value);
}

/**
 * The write of `kind` that began as `turn` is done, of the version whose
 * {@link textsHash} is `texts`: what was said of the version before (and of
 * its `nodes`) no longer holds. What the engine said of the kind since the
 * write began is kept: a line, or a `kinds` answer of the version written.
 */
export function wroteKind(kind: string, turn: number, nodes: readonly string[] = [], texts?: string): void {
    const state = useCoreWritten.getState();
    const stopped = without(state.stopped, nodes);
    const heard = HEARD.get(kind);
    const ofThis = heard !== undefined && (heard.texts === undefined || texts === undefined || heard.texts === texts);
    if (heard !== undefined && heard.turn >= turn && ofThis) {
        useCoreWritten.setState({ stopped });
        return;
    }
    useCoreWritten.setState({ broken: without(state.broken, [kind]), waiting: withoutOne(state.waiting, kind), stopped });
}

/** Take one `problem` line's rest. */
export function heardProblem(rest: string): void {
    const found = problemOf(rest);
    if (!found) return;
    heardOf(found.kind);
    const state = useCoreWritten.getState();
    useCoreWritten.setState({ broken: withOne(state.broken, found.kind, found.error), waiting: withoutOne(state.waiting, found.kind) });
}

/** Take one `failed` line's rest. */
export function heardFailure(rest: string): void {
    const found = failureOf(rest);
    if (!found) return;
    const state = useCoreWritten.getState();
    if (found.what === 'stopped') {
        useCoreWritten.setState({ stopped: withOne(state.stopped, found.node, found.reason) });
        return;
    }
    heardOf(found.kind);
    // It waits for a grant: this version builds.
    if (found.what === 'waits') useCoreWritten.setState({ waiting: new Set(state.waiting).add(found.kind), broken: without(state.broken, [found.kind]), stopped: without(state.stopped, [found.node]) });
    else useCoreWritten.setState({ broken: withOne(state.broken, found.kind, found.error), waiting: withoutOne(state.waiting, found.kind) });
}

/**
 * Take a `kinds` answer: the engine's word, as of the answer, on every
 * written kind. A version that does not build says why (`"problem"`), one
 * that builds says nothing, and whether it waits is its `"allowed"`; a
 * line heard after the answer updates it again.
 */
export function heardKinds(kinds: ReadonlyMap<string, Kind>): void {
    const state = useCoreWritten.getState();
    const broken = new Map<string, BuildError>();
    for (const kind of kinds.values()) {
        if (!isWritten(kind)) continue;
        heardOf(kind.id, typeof kind.texts === 'string' ? kind.texts : undefined);
        if (typeof kind.problem === 'string') broken.set(kind.id, buildError(kind.problem));
    }
    useCoreWritten.setState({ broken, waiting: new Set<string>(), stopped: state.stopped });
}

/** The person allowed `kind`: it runs now, and its nodes start afresh. */
export function heardAllowed(kind: string, nodesOf: (kind: string) => readonly string[]): void {
    const state = useCoreWritten.getState();
    useCoreWritten.setState({ waiting: withoutOne(state.waiting, kind), stopped: without(state.stopped, nodesOf(kind)) });
}

/** Show a node's source in place of its face, or none (`null`). */
export function showSource(node: string | null): void {
    useCoreWritten.setState({ source: node });
}

/** What the page knows of the nodes there are: the patch, and the insides it read. */
export interface CoreNodesRead {
    patch: { nodes: ReadonlyMap<string, { kind: string }> };
    insides: ReadonlyMap<string, { patch: { nodes: ReadonlyMap<string, { kind: string }> } }>;
}

/**
 * Whether the node `id` (`w`, or `g/w` inside the node `g` of a kind made of
 * a patch) is there: undefined when an inside on its way was not read.
 */
export function nodeThere(read: CoreNodesRead, id: string): boolean | undefined {
    const [top, ...inner] = id.split('/');
    let node = read.patch.nodes.get(top!);
    for (const name of inner) {
        if (!node) return false;
        const inside = read.insides.get(node.kind);
        if (!inside) return undefined;
        node = inside.patch.nodes.get(name);
    }
    return node !== undefined;
}

/** The kind holding the node `id` (`g/w`: the kind of `g`), when it is known. */
function holderKind(read: CoreNodesRead, id: string): string | undefined {
    const parts = id.split('/');
    if (parts.length < 2) return undefined;
    let node = read.patch.nodes.get(parts[0]!);
    for (const name of parts.slice(1, -1)) {
        const inside = node && read.insides.get(node.kind);
        node = inside?.patch.nodes.get(name);
    }
    return node?.kind;
}

/** Forget the stops and the source of nodes for which `gone` holds. */
function forgetNodes(gone: (id: string) => boolean): void {
    const state = useCoreWritten.getState();
    const stopped = without(state.stopped, [...state.stopped.keys()].filter(gone));
    const source = state.source !== null && gone(state.source) ? null : state.source;
    if (stopped !== state.stopped || source !== state.source) useCoreWritten.setState({ stopped, source });
}

/**
 * Keep `useCoreWritten` true to the engine from a session: each `kinds`
 * answer says every written kind's verdict (read when attached too, and on
 * every load, reload and reconnect), and a line heard between two answers
 * updates it. A node deleted, or its holder, takes its stop and its source
 * along. No answer says which nodes are stopped, so a conversation with
 * another engine and a patch read afresh (`reloaded`) forget every stop: the
 * engine starts its nodes again on a new start. Each start of an engine
 * makes a new word for its door, so a conversation greeted with the word of
 * the last one is with the same engine, which kept its stops: they stay.
 */
export function attachCoreWritten(session: CoreSession): () => void {
    const nodesOf = (kind: string) => [...session.patch.nodes].filter(([, node]) => node.kind === kind).map(([id]) => id);
    const prune = () => forgetNodes((id) => nodeThere(session, id) === false);
    const forgetStops = () => useCoreWritten.setState({ stopped: new Map() });
    // The engine the stops were heard from, by its door's word.
    let engine: string | null = session.status === 'live' ? session.door().word : null;
    resetCoreWritten();
    if (session.kinds.size) heardKinds(session.kinds);
    const offs = [
        session.on('problem', heardProblem),
        session.on('failed', heardFailure),
        session.on('kindsRead', heardKinds),
        session.on('allowed', (kind) => heardAllowed(kind, nodesOf)),
        session.on('status', (status) => {
            if (status !== 'live') return;
            const word = session.door().word;
            if (word !== engine) forgetStops();
            engine = word;
        }),
        session.on('loaded', prune),
        session.on('op', (op) => {
            if (op.op === 'del' || op.op === 'kind') forgetNodes((id) => id === op.id || id.startsWith(`${op.id}/`));
            prune();
        }),
        session.on('inside', (kind, line) => {
            // An op inside a kind: `w` deleted or made another kind inside a
            // node of it. Its holder is not named, so every `…/w` held by a
            // node of that kind (or by one not read) goes.
            let op: CoreOp | null = null;
            try {
                op = parseOp(line);
            } catch {
                op = null;
            }
            if (op && (op.op === 'del' || op.op === 'kind')) {
                const name = op.id;
                forgetNodes((id) => {
                    // Every place the name stands in the path: `g/w/w` has two.
                    const parts = id.split('/');
                    return parts.some((part, at) => {
                        if (at < 1 || part !== name) return false;
                        const holder = holderKind(session, parts.slice(0, at + 1).join('/'));
                        return holder === undefined || holder === kind;
                    });
                });
            }
            prune();
        }),
        session.on('reloaded', forgetStops),
    ];
    return () => {
        for (const off of offs) off();
        resetCoreWritten();
    };
}
