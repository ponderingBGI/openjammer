/**
 * The patch as text, both ways: what an agent reads of it and what it writes
 * to change it. It is the core's own language (`core/SKILL.md`), one op a
 * line, so an agent says an edit in the fewest words there are:
 *
 *     node echo audio.delay time=0.3
 *     wire osc.audio -> echo.audio
 *     wire echo.audio -> out.audio
 *
 * {@link planEdit} makes the lines the engine is asked for: it takes only ops
 * of the patch, gives a new node another name when its own is taken, adds a
 * sound to those an input already has and puts a value in the place of the
 * old one, and finds each new node a free place beside what it is wired to. Whether the edit is right is the engine's word.
 */

import type { Position } from '../../engine/types';
import { deleteLines, emptyOverlay, freeName, givenName, moveLines, restingSize, type CoreModel } from '../../core/projection';
import { afterStrip, backstage, seenCables, throughCables, throughTrack } from '../../core/backstage';
import { JOINT_KINDS, patchAfter, tidyLines, wireLines, wiresInto } from '../../core/joins';
import { placeOfCable } from '../../core/morph';
import { noteLabel } from '../../components/controls/noteNames';
import { isSound } from '../../core/passes';
import { recordedOf } from '../../core/recorded';
import { fromCards } from '../../core/cards';
import { restSockets, sidePort } from '../../core/restSockets';
import { isAsideOutput } from '../../core/shownOutputs';
import { inBlocks } from '../../utils/blocks';
import { BELOW, freePlace, JOINED, nextColumn, overlap, push, type CardBox, type CardSize } from '../../utils/spawnPlacement';
import { colourOfHex } from '../../core/colourLight';
import { formatNumber, parseOp, printOp, quoteText, splitRef, type CoreDoc, type CoreOp, type Kind, type KindPort } from '../../core/protocol';

const BLOB = /blob:([0-9a-f]{64})/g;
/** How much of a stored file's hash an agent is shown. */
const HASH_SHOWN = 12;

/** The wires between what is shown: what mixes on the way, and what the timeline keeps backstage, is passed over. */
function wiresAsRead(patch: CoreDoc, hidden = backstage(patch)): { from: string; to: string }[] {
    const direct = [...patch.wires].flatMap(([to, from]) => (hidden.has(splitRef(to)[0]) || hidden.has(splitRef(from)[0]) ? [] : [{ from, to }]));
    return [...direct, ...throughCables(patch, hidden)];
}

/**
 * The patch as the person sees it, one op a line: what the timeline keeps
 * backstage is left out, and a cable that goes through it is one wire.
 */
export function printPatch({ patch, layout, song }: Pick<CoreModel, 'patch'> & Partial<Pick<CoreModel, 'layout' | 'song'>>): string {
    const hidden = backstage(patch, layout, song);
    const lines = [...patch.nodes].filter(([id]) => !hidden.has(id)).map(([id, node]) => [`node ${id} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`), ...called(id, layout && givenName(layout, id))].join(' '));
    for (const { from, to } of wiresAsRead(patch, hidden)) lines.push(`wire ${from} -> ${to}`);
    return lines.join('\n').replace(BLOB, (_, hash: string) => `blob:${hash.slice(0, HASH_SHOWN)}`);
}

const called = (id: string, name: string | undefined) => (name && name !== wordsOf(id) ? [`# called ${name}`] : []);

/** What a kind's name and ports do not say, and an agent gets wrong. */
const REMARKS: Record<string, string> = {
    ...fromCards((card) => card.remark),
};

/** How to read a line of {@link printKinds}. */
export const KINDS_LEGEND =
    '`kind (inputs) -> outputs`. `name~` is a stream of sound (or of what follows the `~`), `name!note` are events, `name=1000[20..20000 Hz]` a number with its start value and range, `name=0[0 synth keys, 1 piano]` a number that chooses, `name=0[0 off, 1 on]` a switch, `name=1[1..4 whole]` one that counts, `name:text` another value, a colour as #2a7bff. A wire joins an output and an input that carry the same; a number output can go to any number input. A sound wired into a number moves it by how loud the sound is, from what it is set to up to its most, notes wired into a colour give it another for each chord, and notes wired into a number set it by how high the key is, or, where it chooses among a few, by the white key: C the first, D the second. Notes wired into a trigger press it with each that begins, and a number does when it rises past 0.5: `keys.sustain` is the pedal, a `note.range` with one key is that key.';

/** The first of a long list: a choice of models can have hundreds. */
const few = (words: readonly string[]) => words.slice(0, 8).join(', ') + (words.length > 8 ? `, and ${words.length - 8} more` : '');

/** What the person's ComfyUI says of a workflow. */
function workflowNotes({ comfyui }: Kind): string[] {
    if (!comfyui) return [];
    const missing = comfyui.missing?.length ? [`cannot run, their ComfyUI lacks ${few(comfyui.missing)}`] : [];
    return [`"${comfyui.title}", ${comfyui.file ? 'a workflow of their own' : 'a blueprint'} in ComfyUI`, ...missing];
}

/** One port in a few characters: `audio~` a stream, `notes!note` events, `cutoff=1000[20..20000 Hz]` a number, `words:text` any other value. */
function printPort({ comfyui }: Kind, port: KindPort): string {
    if (port.flow === 'stream') return `${port.name}~${port.type === 'audio' ? '' : port.type}`;
    if (port.flow === 'event') return `${port.name}!${port.type}`;
    const words = comfyui?.choices?.[port.name] ?? (port.type === 'text' ? port.choices : undefined);
    if (words?.length) return `${port.name}:${port.type}[one of ${few(words)}]`;
    if (port.type !== 'number') return `${port.name}:${port.type}`;
    const start = typeof port.default === 'number' ? `=${formatNumber(port.default)}` : '';
    if (port.choices) return `${port.name}${start}[${port.choices.map((name, i) => `${i} ${name.replaceAll('_', ' ')}`).join(', ')}]`;
    const whole = port.step === 1 ? ' whole' : '';
    const range = port.min !== undefined || port.max !== undefined ? `[${port.min ?? ''}..${port.max ?? ''}${whole}${port.unit ? ` ${port.unit}` : ''}]` : port.unit ? `[${port.unit}]` : '';
    return `${port.name}${start}${range}`;
}

const ports = (kind: Kind) => `(${kind.in.map((port) => printPort(kind, port)).join(', ')}) -> ${kind.out.map((port) => printPort(kind, port)).join(', ') || 'nothing'}`;

/** The recorded instruments, which have the same inputs and outputs, on one line, each with the keys it has a sound on. */
function printRecorded(kinds: readonly Kind[]): string[] {
    if (!kinds.length) return [];
    const each = kinds.map(({ id }) => {
        const { keys, sets } = recordedOf(id)!;
        const [low, high] = keys.map((key) => noteLabel(key - (sets.transpose ?? 0)));
        return [id.split('.')[1], `${low}..${high}`, ...Object.entries(sets).map(([port, value]) => `with ${port}=${value}`)].join(' ');
    });
    return [`instrument.<name> ${ports(kinds[0]!)} # recorded, for every instrument a person names. Its name, and the keys it sounds on, silent outside them: ${each.join(', ')}`];
}

/** The plugins of this computer by name alone, a line for each maker: one can have hundreds of knobs, and a computer hundreds of plugins. */
function printPlugins(kinds: readonly Kind[]): string[] {
    const makers = new Map<string, string[]>();
    for (const { id, plugin } of kinds) {
        const cut = id.lastIndexOf('.') + 1;
        const maker = `${id.slice(0, cut)}<name>, ${plugin!.instrument ? 'instruments' : 'effects'} by ${plugin!.vendor}`;
        makers.set(maker, [...(makers.get(maker) ?? []), `${id.slice(cut)}${plugin!.installed ? '' : ' (not installed here)'}`]);
    }
    return [...makers].map(([maker, names]) => `${maker}, plugins of theirs; \`look\` at \`kinds\` of one for its ports before you use it: ${names.join(', ')}`);
}

/** Every kind the engine knows, one a line: its id, its inputs, its outputs. A plugin's are left out unless `whole`. */
export function printKinds(kinds: ReadonlyMap<string, Kind>, whole = false): string {
    // What stands on a cable is put there with it.
    const known = [...kinds.values()].filter((kind) => !kind.converts && !JOINT_KINDS.has(kind.id)).sort((a, b) => a.id.localeCompare(b.id));
    const short = whole ? [] : known.filter(({ plugin }) => plugin);
    const all = whole ? known : known.filter(({ plugin }) => !plugin);
    return [...printRecorded(all.filter(({ id }) => recordedOf(id))), ...all
        .filter(({ id }) => !recordedOf(id))
        .map((kind) => {
            const notes = [
                kind.plugin ? `${kind.plugin.name} by ${kind.plugin.vendor}` : '',
                kind.plugin && !kind.plugin.installed ? 'not installed here' : '',
                kind.worker ? 'the person starts each run' : '',
                ...workflowNotes(kind),
                REMARKS[kind.id] ?? '',
            ].filter(Boolean);
            return `${kind.id} ${ports(kind)}${notes.length ? ` # ${notes.join(', ')}` : ''}`;
        }), ...printPlugins(short)].join('\n');
}

export interface PlannedEdit {
    /** What the engine is asked for, layout lines included. */
    lines: string[];
    /** The nodes it adds, by the ids they get. */
    added: string[];
    /** Every node it touches that will be there after it. */
    touched: string[];
    /** The room on the canvas that what it adds takes. */
    room?: CardBox;
    /** The group that room is in; none, the top. */
    roomIn?: string;
    /** Names it had to change: asked, then given. */
    renamed: Map<string, string>;
    /** The patch as it will be. */
    after: CoreDoc;
    /** The sounds that gave their place to what they go through now, as the text has the wire. */
    gaveWay: { from: string; to: string }[];
    /** What it leaves inside the groups it is about, by their kinds. */
    groups?: ReadonlyMap<string, { kind: Kind; patch: CoreDoc }>;
}

/** Where new cards go, and those that make room for them. */
interface Places {
    placed: Map<string, CardBox>;
    pushed: Map<string, CardBox>;
}

export interface EditPlace {
    /** Where the person pointed, in canvas units. */
    at?: Position;
    /** Where a node is drawn now, placed by the layout or by the page. */
    placeOf: (id: string) => Position | undefined;
    /** How big it is drawn, when it is on the screen. */
    sizeOf?: (id: string) => { width: number; height: number } | undefined;
    /** The part of the canvas the person sees: new nodes land there when there is room. */
    view?: { left: number; top: number; right: number; bottom: number };
    /** How much of it they would see at life size: what is tidied up fits in there, if it can. */
    lifeSize?: CardSize;
    /** What else no node may lie under. */
    kept?: readonly CardBox[];
}

/** `name <id> <words>`, the words quoted or not. */
export const NAME_LINE = /^name (\S+) "?(.*?\S)"?$/;

/**
 * What an id of several words says: `lead_volume` is "Lead volume". One word is
 * read off the id by the canvas itself (`chosenName`), which leaves those with
 * a `_` alone, for the engine and the import make such ids too.
 */
export function wordsOf(id: string): string | undefined {
    if (!/^[a-z]+(?:_[a-z]+)+(?:_?\d+)?$/i.test(id) || !/[a-z]{3}/i.test(id)) return undefined;
    const said = id.replace(/_?(\d+)$/, ' $1').replaceAll('_', ' ');
    return said.charAt(0).toUpperCase() + said.slice(1);
}

/** A colour as the web writes one, where a value stands: the core would read a comment. What is in quotes is passed over. */
const HEX = /"(?:[^"\\]|\\.)*"|(=|^set \S+ )(#(?:[\da-f]{3}){1,2})(?=\s|$)/gi;
const quotedColours = (line: string) => line.replace(HEX, (whole, before?: string, colour?: string) => (colour ? `${before}"${colour}"` : whole));

/** A line without what an agent says behind it, outside of its quotes. */
export const withoutRemark = (line: string) => line.trim().replace(REMARK, '$1');
const REMARK = /^((?:[^"#]|"(?:[^"\\]|\\.)*"|#(?!\s))*?)\s+#\s.*$/;

/** The op a line says, or null. `unwire <node.out> -> <node.in>` pulls one of several wires out: the core's own op names only the input. */
function opOf(line: string): (CoreOp & { from?: string }) | null {
    const one = line.match(/^unwire (\S+) -> (\S+)$/);
    try {
        const op = parseOp(one ? `unwire ${one[2]}` : quotedColours(line));
        return op && one ? { ...op, from: one[1] } : op;
    } catch {
        return null;
    }
}

/** The first of some lines about wires and inputs that says no op. */
export const firstNoOp = (text: string): string | undefined => text.split('\n').map(withoutRemark).find((line) => line && !opOf(line));

/** The lines for an edit written as patch text, or why it is none. `keepPlaces`: where every node is seen is written too. */
export function planEdit(model: CoreModel, claimed: ReadonlySet<string>, text: string, place: EditPlace, keepPlaces = false): PlannedEdit | { refused: string } {
    const ops: Array<CoreOp & { from?: string }> = [];
    let tidy = false;
    const called = new Map<string, string>();
    for (const [i, raw] of text.split('\n').entries()) {
        const line = withoutRemark(raw);
        if (!line) continue;
        if (line === 'tidy') {
            tidy = true;
            continue;
        }
        const [, asked, name] = line.match(NAME_LINE) ?? [];
        if (asked) {
            called.set(asked, name!);
            continue;
        }
        const op = opOf(line);
        if (op) ops.push(op);
        else {
            return { refused: `line ${i + 1} is not an op: ${line}\nAn op is: node <id> <kind> port=value ... | wire <node.out> -> <node.in> | unwire <node.in> | unwire <node.out> -> <node.in> | set <node.port> <value> | unset <node.port> | kind <id> <kind> | del <id> | name <id> <words> | tidy | group <id> <node> <node> ... | ungroup <id>` };
        }
    }
    if (!ops.length && !tidy && !called.size && !keepPlaces) return { refused: 'the edit holds no line' };

    const names = new Map<string, string>();
    const taken = new Set(claimed);
    const removed = new Set(ops.flatMap((op) => (op.op === 'del' ? [op.id] : [])));
    for (const op of ops) {
        if (op.op !== 'node') continue;
        if (names.has(op.id)) return { refused: `two nodes of the edit are named ${op.id}` };
        if (!model.kinds.has(op.kind)) return { refused: `there is no kind ${op.kind}${nearest(op.kind, model.kinds)}` };
        // An id is in use until the engine took its `del`, and what was deleted can come back:
        // a node put in another's place gets a name of its own too.
        const id = freeName(model, op.id, taken);
        taken.add(id);
        names.set(op.id, id);
    }
    const named = (ref: string) => {
        const [id, port] = splitRef(ref);
        return `${names.get(id) ?? id}.${port}`;
    };

    const lines: string[] = [];
    const touched = new Set<string>();
    let after: CoreDoc = { ...model.patch, nodes: new Map(model.patch.nodes), wires: new Map(model.patch.wires) };
    const applyInPlace = (more: readonly string[]) => {
        for (const line of more) {
            let parsed: CoreOp | null = null;
            try {
                parsed = parseOp(line);
            } catch {
                continue;
            }
            if (!parsed) continue;
            if (parsed.op === 'node') after.nodes.set(parsed.id, { kind: parsed.kind, sets: new Map(parsed.sets) });
            else if (parsed.op === 'wire') after.wires.set(parsed.to, parsed.from);
            else if (parsed.op === 'unwire') after.wires.delete(parsed.to);
            else if (parsed.op === 'set' || parsed.op === 'unset') {
                const [id, port] = splitRef(parsed.ref);
                const node = after.nodes.get(id);
                if (!node) continue;
                const sets = new Map(node.sets);
                if (parsed.op === 'set') sets.set(port, parsed.value);
                else sets.delete(port);
                after.nodes.set(id, { ...node, sets });
            } else if (parsed.op === 'del') {
                after.nodes.delete(parsed.id);
                for (const [to, from] of after.wires) if (splitRef(to)[0] === parsed.id || splitRef(from)[0] === parsed.id) after.wires.delete(to);
            } else if (parsed.op === 'kind') {
                after = patchAfter(after, [line], model.kinds);
            }
        }
    };
    const say = (...more: string[]) => {
        lines.push(...more);
        applyInPlace(more);
    };
    /** `more`, and what it leaves over of wires that added up in one input. */
    const pull = (...more: string[]) => say(...more, ...tidyLines(after, more, [], undefined, model.kinds));
    // What is kept backstage is not in the text ({@link printPatch}): a wire of the text goes through it.
    const end = (ref: string) => throughTrack(after, named(ref));
    const start = (ref: string) => afterStrip(after, named(ref));
    const touch = (ref: string) => touched.add(splitRef(ref)[0]);
    const mint = (base: string) => {
        const id = freeName(model, base, taken);
        taken.add(id);
        return id;
    };
    const wireOps = ops.filter((one): one is Extract<CoreOp, { op: 'wire' }> => one.op === 'wire');
    let wiresByTarget: Map<string, Extract<CoreOp, { op: 'wire' }>[]> | null = null;
    const wiresIntoTarget = (to: string) => {
        if (!wiresByTarget) {
            wiresByTarget = new Map();
            for (const w of wireOps) {
                const target = end(w.to);
                const list = wiresByTarget.get(target);
                if (list) list.push(w);
                else wiresByTarget.set(target, [w]);
            }
        }
        return wiresByTarget.get(to) ?? [];
    };
    for (const [i, op] of ops.entries()) {
        switch (op.op) {
            case 'node': {
                const id = names.get(op.id)!;
                say(printOp({ ...op, id, sets: op.sets.map(([port, value]) => [port, written(model, op.kind, port, value)]) }));
                touched.add(id);
                break;
            }
            case 'wire': {
                const to = end(op.to);
                const from = start(op.from);
                // What the edit itself wires there stays beside it.
                const asked = new Set<string>();
                for (const one of wiresIntoTarget(to)) asked.add(start(one.from));
                say(...wireLines(after, model.kinds, from, to, mint, (other) => asked.has(other)));
                touch(to);
                touch(from);
                // Connecting a timeline.track or backstage strip/joint can change where throughTrack() resolves subsequent targets.
                const fromKind = after.nodes.get(splitRef(from)[0])?.kind ?? '';
                const toKind = after.nodes.get(splitRef(to)[0])?.kind ?? '';
                if (fromKind === 'timeline.track' || toKind === 'timeline.track' || JOINT_KINDS.has(fromKind) || JOINT_KINDS.has(toKind)) {
                    wiresByTarget = null;
                }
                break;
            }
            case 'unwire': {
                const to = end(op.to);
                const from = op.from && start(op.from);
                const straight = from ? wiresInto(after, to).filter((wire) => wire.from === from).map((wire) => wire.to) : [to].filter((ref) => after.wires.has(ref));
                // Past a group of tracks, which the text does not show, it is known by the wire the canvas would pull.
                const wires = straight.length || !op.from ? straight : [...seenCables(after)].filter(([, cable]) => cable.from === named(op.from!) && cable.to === named(op.to)).map(([wire]) => wire);
                for (const wire of wires) pull(`unwire ${wire}`);
                if (wires.length) {
                    touch(to);
                    wiresByTarget = null;
                }
                break;
            }
            case 'set': {
                const [id, port] = splitRef(named(op.ref));
                say(printOp({ op: 'set', ref: named(op.ref), value: written(model, after.nodes.get(id)?.kind, port, op.value) }));
                touch(named(op.ref));
                break;
            }
            case 'unset':
                say(printOp({ op: 'unset', ref: named(op.ref) }));
                touch(named(op.ref));
                break;
            case 'kind': {
                if (!model.kinds.has(op.kind)) return { refused: `there is no kind ${op.kind}${nearest(op.kind, model.kinds)}` };
                const id = names.get(op.id) ?? op.id;
                // The engine drops the wires that do not fit the new kind. One that a later line
                // is about goes first, so that what that line asks for does not hang on it.
                for (const later of ops.slice(i + 1)) {
                    if (later.op !== 'wire' && later.op !== 'unwire') continue;
                    for (const wire of wiresInto(after, named(later.to))) if ([wire.to, named(later.to), wire.from].some((ref) => splitRef(ref)[0] === id)) pull(`unwire ${wire.to}`);
                }
                pull(printOp({ ...op, id }));
                touched.add(id);
                wiresByTarget = null;
                break;
            }
            case 'del':
                if (!model.patch.nodes.has(op.id)) return { refused: `there is no node ${op.id}` };
                pull(...deleteLines({ ...model, patch: after }, [op.id]));
                wiresByTarget = null;
                break;
        }
    }
    for (const id of removed) touched.delete(id);
    const given = new Map([...called].map(([asked, name]) => [names.get(asked) ?? asked, name]));
    const lost = [...given.keys()].find((id) => !after.nodes.has(id));
    if (lost) return { refused: `there is no node ${lost}` };
    for (const id of given.keys()) touched.add(id);
    for (const id of names.values()) if (!given.has(id) && wordsOf(id)) given.set(id, wordsOf(id)!);

    const hidden = backstage(after, model.layout, model.song);
    const added = [...names.values()].filter((id) => !hidden.has(id));
    const cablesAfter = cablesSeen(after);
    const { placed, pushed } = tidy ? placeAll(model, after, place, cablesAfter) : placeNew(model, after, added, place, cablesAfter);
    // A name is kept with the place.
    lines.push(...placeLines(model, after, { placed, pushed }, place, given.size > 0 || keepPlaces));
    for (const [id, name] of given) lines.push(`layout set ${id}.text ${quoteText(name)}`);
    // Asked for, a wire that goes is no news.
    const unwiredInputs = new Set<string>();
    const unwiredPairs = new Set<string>();
    const rekindedNodes = new Set<string>();
    for (const op of ops) {
        if (op.op === 'unwire') {
            const to = named(op.to);
            if (op.from) unwiredPairs.add(`${named(op.from)} ${to}`);
            else unwiredInputs.add(to);
        } else if (op.op === 'kind') {
            rekindedNodes.add(names.get(op.id) ?? op.id);
        }
    }
    const askedOff = (from: string, to: string, source: string, target: string) =>
        unwiredInputs.has(to) || unwiredPairs.has(`${from} ${to}`) || rekindedNodes.has(source) || rekindedNodes.has(target);
    const changedFromBefore: Array<{ from: string; to: string }> = [];
    for (const [to, from] of model.patch.wires) {
        if (after.wires.get(to) !== from) changedFromBefore.push({ from, to });
    }
    const gaveWay = !changedFromBefore.length
        ? []
        : (() => {
              const still = new Set(cablesAfter.map(({ from, to }) => `${from} ${to}`));
              // Fast path: if no node in the patch before can trigger backstage hiding
              // (see backstage.ts: tracks, joints, metronome clicks, transports, or sway/level),
              // visible wires in model.patch equal model.patch.wires and only changedFromBefore can leave `still`.
              let mayHaveBackstage = false;
              for (const { kind } of model.patch.nodes.values()) {
                  if (
                      kind === 'timeline.track'
                      || kind === 'audio.click'
                      || kind === 'ctl.transport'
                      || kind === 'ctl.sway'
                      || kind === 'audio.level'
                      || JOINT_KINDS.has(kind)
                  ) {
                      mayHaveBackstage = true;
                      break;
                  }
              }
              const candidates = mayHaveBackstage ? wiresAsRead(model.patch) : changedFromBefore;
              return candidates.filter(({ from, to }) => {
                  const [[source], [target, port]] = [splitRef(from), splitRef(to)];
                  const kind = model.kinds.get(after.nodes.get(target)?.kind ?? '');
                  return !still.has(`${from} ${to}`) && after.nodes.has(source) && kind?.in.some((one) => one.name === port && isSound(one)) && !askedOff(from, to, source, target);
              });
          })();
    return { lines, added, gaveWay, room: around([...placed.values(), ...pushed.values()]), touched: [...touched], renamed: new Map([...names].filter(([asked, given]) => asked !== given)), after };
}

/** The lines that put cards at places. The others get the places they are seen at written too, or the next look at the patch would lay them out anew. */
function placeLines(model: CoreModel, after: CoreDoc, { placed, pushed }: Places, place: EditPlace, all = false): string[] {
    const lines = [...placed].map(([id, at]) => `layout node ${id} place x=${Math.round(at.x)} y=${Math.round(at.y)}`);
    if (!lines.length && !pushed.size && !all) return [];
    let allPlaced = true;
    for (const id of model.patch.nodes.keys()) {
        if (!after.nodes.has(id)) continue;
        if (model.layout.nodes.get(id)?.kind !== 'place') {
            allPlaced = false;
            break;
        }
    }
    if (allPlaced) {
        let pushedHasKeys = false;
        for (const id of pushed.keys()) {
            const node = model.patch.nodes.get(id);
            if (node && after.nodes.has(id) && node.kind === 'keys.in') {
                pushedHasKeys = true;
                break;
            }
        }
        if (!pushedHasKeys) {
            for (const [id, at] of pushed) {
                if (!model.patch.nodes.has(id) || !after.nodes.has(id)) continue;
                lines.push(`layout set ${id}.x ${Math.round(at.x)}`, `layout set ${id}.y ${Math.round(at.y)}`);
            }
            return lines;
        }
    }
    const there = new Map([...model.patch.nodes].filter(([id]) => after.nodes.has(id)));
    const positions = new Map([...there.keys()].flatMap((id) => (place.placeOf(id) ? [[id, place.placeOf(id)!] as const] : [])));
    return [...lines, ...moveLines({ ...model, patch: { ...model.patch, nodes: there } }, { ...emptyOverlay(), positions }, pushed)];
}

/** The lines that give the cards `added`, which `after` has and `model` lacks, their places. */
export const newPlaces = (model: CoreModel, after: CoreDoc, added: readonly string[], place: EditPlace): string[] => placeLines(model, after, placeNew(model, after, added, place), place);

/** A value as the engine reads it: an agent forgets the quotes around a word. */
function written(model: CoreModel, kind: string | undefined, port: string, value: string): string {
    const type = model.kinds.get(kind ?? '')?.in.find(({ name }) => name === port)?.type;
    if (type === 'colour') return lightOf(value);
    return type === 'text' && !/^"|^nothing$/.test(value) ? quoteText(value) : wholeBlobs(model, value);
}

/** A colour written `"#2a7bff"` or `"#fff"`, in the core's own light. */
function lightOf(value: string): string {
    const hex = /^"#([\da-f]{3}|[\da-f]{6})"$/i.exec(value)?.[1];
    if (!hex) return value;
    const [r, g, b] = colourOfHex(`#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}`, 1);
    return [r, g, b].map(formatNumber).join(',');
}

/** A stored file named by the start of its hash, named whole again. */
function wholeBlobs(model: CoreModel, value: string): string {
    if (!value.startsWith('blob:')) return value;
    const said = value.slice(5).split(':', 1)[0]!;
    if (said.length < HASH_SHOWN || said.length >= 64) return value;
    for (const node of model.patch.nodes.values()) {
        for (const kept of node.sets.values()) {
            if (kept.startsWith(`blob:${said}`)) return `blob:${kept.slice(5, 5 + 64)}${value.slice(5 + said.length)}`;
        }
    }
    return value;
}

function nearest(asked: string, kinds: ReadonlyMap<string, Kind>): string {
    const word = asked.split('.').pop()!.toLowerCase();
    const near = [...kinds.keys()].filter((id) => id.includes(word) || word.includes(id.split('.').pop()!)).slice(0, 5);
    return near.length ? `; near it: ${near.join(', ')}` : '; `look` with what: "kinds" lists them all';
}

/**
 * Places for new nodes. Those wired to each other are laid out together, sound
 * going from left to right, and land as one: right of what feeds them, else
 * left of what they feed, else where the person pointed, else under
 * everything. When that place is taken or out of sight, the nearest free one
 * in sight, still left of what they feed where there is room; and when there is none, down until they cover nothing.
 *
 * What is on the canvas already stays where it is, but for two cases: put in
 * the middle of a wire, they push what comes after it to the right, as far as
 * they need, so that the sound still reads from left to right; and a node that
 * grew with its new kind or cables pushes away what it would lie on.
 */
function placeNew(model: CoreModel, after: CoreDoc, added: readonly string[], place: EditPlace, precomputedCables?: readonly { from: string; to: string }[]): Places {
    const boxes = new Map<string, CardBox>();
    const placed = new Map<string, CardBox>();
    const pushed = new Map<string, CardBox>();
    if (!added.length && !place.sizeOf) {
        let anyRekinded = false;
        for (const [id, { kind }] of after.nodes) {
            const prev = model.patch.nodes.get(id);
            if (prev && prev.kind !== kind) {
                anyRekinded = true;
                break;
            }
        }
        if (!anyRekinded) return { placed, pushed };
    }
    const cables = precomputedCables ?? cablesSeen(after);
    const grown: string[] = [];
    const sizeOf = sizesAfter(model, after, place, cables);
    for (const [id, { kind }] of after.nodes) {
        const at = model.patch.nodes.has(id) ? place.placeOf(id) : undefined;
        if (!at) continue;
        boxes.set(id, { ...at, ...sizeOf(id) });
        const was = place.sizeOf?.(id);
        const now = boxes.get(id)!;
        // By its new kind, or by what its new cables bring out on it.
        if (model.patch.nodes.get(id)!.kind !== kind || (was && (now.width > was.width || now.height > was.height))) grown.push(id);
    }
    for (const id of grown) {
        const box = boxes.get(id)!;
        const was = place.sizeOf?.(id) ?? restingSize(model, model.patch.nodes.get(id)!.kind, id);
        const lies = [...boxes].filter(([other, one]) => other !== id && overlap(one, box));
        const [below, aside] = [lies.filter(([, { y }]) => y >= box.y + was.height), lies.filter(([, { y }]) => y < box.y + was.height)];
        const moves = [
            ...(below.length ? push(boxes, below.map(([other]) => other), 'y', box.y + box.height + BELOW - Math.min(...below.map(([, { y }]) => y))) : []),
            ...(aside.length ? push(boxes, aside.map(([other]) => other), 'x', box.x + box.width + JOINED - Math.min(...aside.map(([, { x }]) => x))) : []),
        ];
        for (const [other, to] of moves) {
            if (other === id) continue;
            boxes.set(other, to);
            pushed.set(other, to);
        }
    }
    if (!added.length) return { placed, pushed };
    const joins = joinsFrom(cables);
    const joinsByFrom = new Map<string, string[]>();
    const joinsByTo = new Map<string, string[]>();
    for (const { from, to } of joins) {
        let out = joinsByFrom.get(from);
        if (!out) {
            out = [];
            joinsByFrom.set(from, out);
        }
        out.push(to);
        let into = joinsByTo.get(to);
        if (!into) {
            into = [];
            joinsByTo.set(to, into);
        }
        into.push(from);
    }
    let under = 0;
    let minX = 40;
    for (const box of boxes.values()) {
        if (box.y + box.height + BELOW > under) under = box.y + box.height + BELOW;
        if (box.x < minX) minX = box.x;
    }
    const start = place.at ?? { x: minX, y: boxes.size ? under : 40 };
    for (const group of groupsOf(added, joins)) {
        const { spots, size } = layOut(group, joins, new Map(group.map((id) => [id, sizeOf(id)])));
        // The place of the whole group that puts one of its nodes beside one that is there.
        const beside = (inside: string, x: number, y: number) => ({ x: x - spots.get(inside)!.x, y: y - spots.get(inside)!.y });
        const heard: { to: string; box: CardBox }[] = [];
        const fed: { from: string; to: string; box: CardBox }[] = [];
        for (const id of group) {
            for (const from of joinsByTo.get(id) ?? []) {
                const box = boxes.get(from);
                if (box) heard.push({ to: id, box });
            }
            for (const to of joinsByFrom.get(id) ?? []) {
                const box = boxes.get(to);
                if (box) fed.push({ from: id, to, box });
            }
        }
        const wishes = heard.length
            ? heard.map(({ to, box }) => beside(to, box.x + box.width + JOINED, box.y))
            : fed.map(({ from, box }) => beside(from, box.x - JOINED - spots.get(from)!.width, box.y));
        const wish = !wishes.length ? start : { x: (heard.length ? Math.max : Math.min)(...wishes.map(({ x }) => x)), y: Math.min(...wishes.map(({ y }) => y)) };
        const before = Math.max(...heard.map(({ box }) => box.x + box.width));
        const next = Math.min(...fed.map(({ box }) => box.x));
        // In the middle of a wire: what it feeds makes room, also where it stood left of what is heard.
        const between = heard.length > 0 && fed.length > 0;
        if (between) {
            // What of the group stands between the two; the rest of it may lie elsewhere.
            const wide = Math.max(...fed.map(({ from }) => spots.get(from)!.x + spots.get(from)!.width)) - Math.min(...heard.map(({ to }) => spots.get(to)!.x));
            for (const [id, box] of push(boxes, fed.map(({ to }) => to), 'x', before + JOINED + wide + JOINED - next)) {
                boxes.set(id, box);
                (placed.has(id) ? placed : pushed).set(id, box);
            }
        }
        const goes = fed.map(({ to }) => boxes.get(to)!);
        const taken = [...boxes.values(), ...(place.kept ?? [])];
        // In the middle there is room now, in sight or not, unless another stands there.
        const middle = between && !taken.some((box) => overlap(box, { ...wish, ...size }));
        const order = { ...(heard.length ? { after: before } : {}), ...(between || !heard.length ? { before: Math.min(...goes.map(({ x }) => x)) } : {}) };
        let at = middle ? wish : freePlace(wish, size, taken, place.view, order);
        // Rather than one long column, seen from far away, they begin another: what they feed moves on once more.
        const aside = !middle && place.view ? nextColumn(boxes, fed.map(({ to }) => to), { ...at, ...size }, place.view, place.kept) : null;
        if (aside) {
            for (const [id, box] of aside.moved) {
                boxes.set(id, box);
                (placed.has(id) ? placed : pushed).set(id, box);
            }
            at = aside.at;
        }
        for (const [id, spot] of spots) {
            const box = { ...spot, x: at.x + spot.x, y: at.y + spot.y };
            boxes.set(id, box);
            placed.set(id, box);
        }
    }
    return { placed, pushed };
}

/**
 * A place for every node, the canvas tidied up: what is wired together stands
 * together, sound going from left to right, as large as the window can show all
 * of it (`inBlocks`). What stood higher stays higher.
 */
function placeAll(model: CoreModel, after: CoreDoc, place: EditPlace, precomputedCables?: readonly { from: string; to: string }[]): Places {
    const placed = new Map<string, CardBox>();
    const pushed = new Map<string, CardBox>();
    const hidden = backstage(after, model.layout, model.song);
    const cables = precomputedCables ?? cablesSeen(after);
    const sizeOf = sizesAfter(model, after, place, cables);
    const spotOf = (id: string) => (model.patch.nodes.has(id) ? place.placeOf(id) : undefined) ?? { x: Infinity, y: Infinity };
    const byHeight = (a: string, b: string) => {
        const [one, other] = [spotOf(a), spotOf(b)];
        return one.y === other.y ? (one.x === other.x ? 0 : one.x - other.x) : one.y - other.y;
    };
    const ids = [...after.nodes.keys()].filter((id) => !hidden.has(id)).sort(byHeight);
    const corner = ids.map(spotOf).filter(({ x }) => x !== Infinity);
    const left = corner.length ? Math.min(...corner.map(({ x }) => x)) : 40;
    const top = corner.length ? Math.min(...corner.map(({ y }) => y)) : 40;
    for (const [id, spot] of inBlocks(ids, joinsFrom(cables), sizeOf, place.lifeSize ?? { width: 1500, height: 800 })) {
        (model.patch.nodes.has(id) ? pushed : placed).set(id, { ...spot, x: left + spot.x, y: top + spot.y });
    }
    return { placed, pushed };
}

/** Where every card stands once `after` is there, `added` or the whole canvas given places anew, and the room that takes. */
export function placesAfter(model: CoreModel, after: CoreDoc, added: readonly string[], place: EditPlace, tidy: boolean): { spots: Map<string, Position>; room?: CardBox } {
    const { placed, pushed } = tidy ? placeAll(model, after, place) : placeNew(model, after, added, place);
    const spots = new Map([...after.nodes.keys()].flatMap((id) => {
        const at = placed.get(id) ?? pushed.get(id) ?? (model.patch.nodes.has(id) ? place.placeOf(id) : undefined);
        return at ? [[id, { x: Math.round(at.x), y: Math.round(at.y) }] as const] : [];
    }));
    return { spots, room: around([...placed.values(), ...pushed.values()]) };
}

/** Index a patch's wires by incident node so restingSize/nodeSize only scans a node's own wires (O(degree) vs O(W)). */
function wiresByIncidentNode(wires: ReadonlyMap<string, string>): Map<string, Map<string, string>> {
    const map = new Map<string, Map<string, string>>();
    const add = (node: string, to: string, from: string) => {
        let m = map.get(node);
        if (!m) {
            m = new Map();
            map.set(node, m);
        }
        m.set(to, from);
    };
    for (const [to, from] of wires) {
        const toNode = splitRef(to)[0];
        const fromNode = splitRef(from)[0];
        add(toNode, to, from);
        if (fromNode !== toNode) add(fromNode, to, from);
    }
    return map;
}

const EMPTY_WIRES = new Map<string, string>();

/** How big each node will be drawn after an edit. */
function sizesAfter(
    model: CoreModel,
    after: CoreDoc,
    place: EditPlace,
    cablesAfter?: readonly { from: string; to: string }[],
): (id: string) => CardSize {
    const then = socketsSeen(model, after, cablesAfter);
    const afterByNode = wiresByIncidentNode(after.wires);
    let before: ReturnType<typeof socketsSeen> | null = null;
    let beforeByNode: Map<string, Map<string, string>> | null = null;
    const rewired = new Set<string>();
    for (const [to, from] of after.wires) {
        if (model.patch.wires.get(to) !== from) {
            rewired.add(splitRef(to)[0]);
            rewired.add(splitRef(from)[0]);
        }
    }
    const localModel = (base: CoreModel, doc: CoreDoc, byNode: Map<string, Map<string, string>>, id: string): CoreModel => ({
        ...base,
        patch: { nodes: doc.nodes, wires: byNode.get(id) ?? EMPTY_WIRES },
    });
    const sizeCache = new Map<string, CardSize>();
    const cachedRestingSize = (
        doc: CoreDoc,
        byNode: Map<string, Map<string, string>>,
        kind: string,
        id: string,
        shown: { in: ReadonlySet<string>; out: ReadonlySet<string> },
    ): CardSize => {
        // Tracks (`isSoundTrack`) and groups (`dialsOutside`) depend on extra topology; compute directly.
        if (kind === 'timeline.track' || kind.startsWith('group.')) {
            return restingSize(localModel(model, doc, byNode, id), kind, id, shown);
        }
        const node = doc.nodes.get(id);
        let setsKey = '';
        if (node && node.sets.size) {
            const keys: string[] = [];
            for (const [port, val] of node.sets) if (val) keys.push(port);
            if (keys.length > 1) keys.sort();
            setsKey = keys.join(',');
        }
        const localWires = byNode.get(id) ?? EMPTY_WIRES;
        let inKey = '';
        if (localWires.size) {
            const ins: string[] = [];
            for (const to of localWires.keys()) {
                const [toNode, toPort] = splitRef(to);
                if (toNode === id) ins.push(toPort);
            }
            if (ins.length > 1) ins.sort();
            inKey = ins.join(',');
        }
        const shownIn = shown.in.size <= 1 ? [...shown.in][0] ?? '' : [...shown.in].sort().join(',');
        const shownOut = shown.out.size <= 1 ? [...shown.out][0] ?? '' : [...shown.out].sort().join(',');
        const cacheKey = `${kind}\0${setsKey}\0${inKey}\0${shownIn}\0${shownOut}`;
        const hit = sizeCache.get(cacheKey);
        if (hit) return hit;
        const size = restingSize(localModel(model, doc, byNode, id), kind, id, shown);
        sizeCache.set(cacheKey, size);
        return size;
    };
    return (id) => {
        const { kind } = after.nodes.get(id)!;
        const reckoned = () => cachedRestingSize(after, afterByNode, kind, id, then(id));
        const was = model.patch.nodes.get(id)?.kind === kind ? place.sizeOf?.(id) : undefined;
        if (!was || !rewired.has(id)) return was ?? reckoned();
        // Drawn already: it grows by what its new cables add.
        if (!before) before = socketsSeen(model, model.patch);
        if (!beforeByNode) beforeByNode = wiresByIncidentNode(model.patch.wires);
        const [old, next] = [cachedRestingSize(model.patch, beforeByNode, kind, id, before(id)), reckoned()];
        return { width: was.width + Math.max(0, next.width - old.width), height: was.height + Math.max(0, next.height - old.height) };
    };
}

/** The sockets each card of a patch shows until it is opened. */
function socketsSeen(
    model: CoreModel,
    patch: CoreDoc,
    precomputed?: readonly { from: string; to: string }[],
): (id: string) => { in: ReadonlySet<string>; out: ReadonlySet<string> } {
    const ends = { in: new Map<string, Map<string, Set<string>>>(), out: new Map<string, Map<string, Set<string>>>() };
    const note = (side: 'in' | 'out', ref: string, other: string) => {
        const [id, port] = splitRef(ref);
        let ports = ends[side].get(id);
        if (!ports) {
            ports = new Map();
            ends[side].set(id, ports);
        }
        let set = ports.get(port);
        if (!set) {
            set = new Set();
            ports.set(port, set);
        }
        set.add(side === 'out' ? placeOfCable(patch.nodes.get(id)?.kind, port, splitRef(other)[0]) : splitRef(other)[0]);
    };
    for (const { from, to } of precomputed ?? cablesSeen(patch)) {
        note('in', to, from);
        note('out', from, to);
    }
    const emptyEnds = new Map<string, Set<string>>();
    const kindPortListCache = new Map<string, { in: ReturnType<typeof sidePort>[]; out: ReturnType<typeof sidePort>[] }>();
    const portsFor = (kind: Kind | undefined, side: 'in' | 'out') => {
        if (!kind) return [];
        let cached = kindPortListCache.get(kind.id);
        if (!cached) {
            cached = {
                in: kind.in.map((port) => sidePort(port.name, port, false)),
                out: kind.out.map((port) => sidePort(port.name, port, isAsideOutput(kind, port.name))),
            };
            kindPortListCache.set(kind.id, cached);
        }
        return cached[side];
    };
    // For 0 or 1 wired port on a side, restSockets depends solely on (kind, side, singlePortName).
    const simpleSocketCache = new Map<string, ReadonlySet<string>>();
    const shownSide = (kind: Kind | undefined, side: 'in' | 'out', sideEnds: Map<string, Set<string>>): ReadonlySet<string> => {
        if (sideEnds.size <= 1) {
            const onlyPort = sideEnds.size === 1 ? sideEnds.keys().next().value! : '';
            const key = `${kind?.id ?? ''}\0${side}\0${onlyPort}`;
            const hit = simpleSocketCache.get(key);
            if (hit) return hit;
            const res = restSockets(side, portsFor(kind, side), sideEnds).shown;
            simpleSocketCache.set(key, res);
            return res;
        }
        return restSockets(side, portsFor(kind, side), sideEnds).shown;
    };
    return (id) => {
        const kind = model.kinds.get(patch.nodes.get(id)?.kind ?? '');
        return {
            in: shownSide(kind, 'in', ends.in.get(id) ?? emptyEnds),
            out: shownSide(kind, 'out', ends.out.get(id) ?? emptyEnds),
        };
    };
}

/** The cables as the person sees them: one through what is kept backstage goes from end to end. */
function cablesSeen(after: CoreDoc): Array<{ from: string; to: string }> {
    const hidden = backstage(after);
    const out: Array<{ from: string; to: string }> = [];
    for (const [to, from] of after.wires) {
        if (!hidden.has(splitRef(from)[0]) && !hidden.has(splitRef(to)[0])) out.push({ from, to });
    }
    for (const { from, to } of throughCables(after, hidden)) {
        if (!hidden.has(splitRef(from)[0]) && !hidden.has(splitRef(to)[0])) out.push({ from, to });
    }
    return out;
}

/** Which node feeds which, as the person sees it. */
const joinsFrom = (cables: readonly { from: string; to: string }[]): Join[] => cables.map(({ from, to }) => ({ from: splitRef(from)[0], to: splitRef(to)[0] }));

function around(boxes: readonly CardBox[]): CardBox | undefined {
    if (!boxes.length) return undefined;
    const x = Math.min(...boxes.map((box) => box.x));
    const y = Math.min(...boxes.map((box) => box.y));
    return { x, y, width: Math.max(...boxes.map((box) => box.x + box.width)) - x, height: Math.max(...boxes.map((box) => box.y + box.height)) - y };
}

type Join = { from: string; to: string };

/** The new nodes, those that are wired to each other together. */
function groupsOf(added: readonly string[], joins: readonly Join[]): string[][] {
    const order = new Map(added.map((id, i) => [id, i]));
    const group = new Map(added.map((id) => [id, [id]]));
    for (const { from, to } of joins) {
        const [a, b] = [group.get(from), group.get(to)];
        if (!a || !b || a === b) continue;
        a.push(...b);
        for (const id of b) group.set(id, a);
    }
    // In the order they were written, whichever cable came first: deck A stands over deck B.
    return [...new Set(group.values())].map((ids) => ids.sort((a, b) => order.get(a)! - order.get(b)!));
}

/** How high a cable is that goes past a column: from the top of the card it leaves to under its socket. */
const LANE = 60;

/**
 * A group on a sheet of its own: a column for each step the sound takes. A node
 * stands level with what feeds it where there is room, so that a chain is a
 * row, and one that hears nothing under the others, clear of a cable going past.
 */
function layOut(group: readonly string[], joins: readonly Join[], sizes: ReadonlyMap<string, CardSize>): { spots: Map<string, CardBox>; size: CardSize } {
    const within = joins.filter(({ from, to }) => sizes.has(from) && sizes.has(to));
    const step = new Map<string, number>();
    const left = new Set(group);
    while (left.size) {
        // What everything it hears has a step for, first; a loop is broken by the first that is left.
        const ready = [...left].find((id) => within.every(({ from, to }) => to !== id || !left.has(from))) ?? [...left][0]!;
        left.delete(ready);
        step.set(ready, Math.max(0, ...within.flatMap(({ from, to }) => (to === ready && step.has(from) ? [step.get(from)! + 1] : []))));
    }
    // What hears nothing stands right before what it feeds, not at the far left.
    for (const id of group) {
        const next = within.flatMap(({ from, to }) => (from === id ? [step.get(to)! - 1] : []));
        if (next.length && !within.some(({ to }) => to === id)) step.set(id, Math.max(0, Math.min(...next)));
    }
    const spots = new Map<string, CardBox>();
    let x = 0;
    let height = 0;
    for (let column = 0; column <= Math.max(...step.values()); column++) {
        const ids = group.filter((id) => step.get(id) === column);
        if (!ids.length) continue;
        const level = (id: string) => Math.min(...within.flatMap(({ from, to }) => (to === id && step.get(from)! < column ? [spots.get(from)!.y] : [])));
        const past = within.filter(({ from, to }) => step.get(from)! < column && step.get(to)! > column);
        const rows: Array<{ id?: string; y: number; height: number }> = [
            ...ids.map((id) => ({ id, y: level(id), height: sizes.get(id)!.height })),
            ...past.map(({ from }) => ({ y: spots.get(from)!.y, height: LANE })),
        ];
        let next = 0;
        for (const row of rows.sort((a, b) => (a.y === b.y ? 0 : a.y - b.y))) {
            const y = row.y === Infinity ? next : Math.max(next, row.y);
            if (row.id !== undefined) {
                spots.set(row.id, { x, y, ...sizes.get(row.id)! });
                height = Math.max(height, y + row.height);
            }
            next = y + row.height + BELOW;
        }
        x += Math.max(...ids.map((id) => sizes.get(id)!.width)) + JOINED;
    }
    return { spots, size: { width: x - JOINED, height } };
}
