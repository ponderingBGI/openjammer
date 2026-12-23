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
 * of the patch, gives a new node another name when its own is taken, takes
 * away a wire an input already has, and finds each new node a free place
 * beside what it is wired to. Whether the edit is right is the engine's word.
 */

import type { Position } from '../../engine/types';
import { deleteLines, freeName, nodeSize, type CoreModel } from '../../core/projection';
import { VOICE_FAMILIES } from '../../core/liveFaces';
import { formatNumber, parseOp, printOp, splitRef, type CoreOp, type Kind, type KindPort } from '../../core/protocol';

const BLOB = /blob:([0-9a-f]{64})/g;
/** How much of a stored file's hash an agent is shown. */
const HASH_SHOWN = 12;

/** The patch, one op a line. */
export function printPatch(model: CoreModel): string {
    const lines = [...model.patch.nodes].map(([id, node]) => [`node ${id} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`)].join(' '));
    for (const [to, from] of model.patch.wires) lines.push(`wire ${from} -> ${to}`);
    return lines.join('\n').replace(BLOB, (_, hash: string) => `blob:${hash.slice(0, HASH_SHOWN)}`);
}

/** What the numbers of an input that chooses stand for, where its manifest has only the numbers. */
const CHOICES: Record<string, readonly string[]> = {
    'audio.voice.family': VOICE_FAMILIES,
    'audio.filter.mode': ['low-pass', 'high-pass', 'band-pass', 'notch'],
};

/** What a kind's name and ports do not say, and an agent gets wrong. */
const REMARKS: Record<string, string> = {
    'keys.in': 'notes from the computer keyboard and from MIDI keys; it plays while the person has chosen its card',
};

/** How to read a line of {@link printKinds}. */
export const KINDS_LEGEND =
    '`kind (inputs) -> outputs`. `name~` is a stream of sound (or of what follows the `~`), `name!note` are events, `name=1000[20..20000 Hz]` a number with its start value and range, `name=0[0 Keys, 1 Piano]` a number that chooses, `name:text` another value. A wire joins an output and an input that carry the same; a number output can go to any number input.';

/** One port in a few characters: `audio~` a stream, `notes!note` events, `cutoff=1000[20..20000 Hz]` a number, `words:text` any other value. */
function printPort(kind: string, port: KindPort): string {
    if (port.flow === 'stream') return `${port.name}~${port.type === 'audio' ? '' : port.type}`;
    if (port.flow === 'event') return `${port.name}!${port.type}`;
    if (port.type !== 'number') return `${port.name}:${port.type}`;
    const start = typeof port.default === 'number' ? `=${formatNumber(port.default)}` : '';
    const choices = CHOICES[`${kind}.${port.name}`];
    if (choices) return `${port.name}${start}[${choices.map((name, i) => `${i} ${name}`).join(', ')}]`;
    const range = port.min !== undefined || port.max !== undefined ? `[${port.min ?? ''}..${port.max ?? ''}${port.unit ? ` ${port.unit}` : ''}]` : port.unit ? `[${port.unit}]` : '';
    return `${port.name}${start}${range}`;
}

/** Every kind the engine knows, one a line: its id, its inputs, its outputs. */
export function printKinds(kinds: ReadonlyMap<string, Kind>): string {
    return [...kinds.values()]
        .filter((kind) => !kind.converts)
        .sort((a, b) => a.id.localeCompare(b.id))
        .map((kind) => {
            const notes = [
                kind.plugin ? `${kind.plugin.name} by ${kind.plugin.vendor}` : '',
                kind.plugin && !kind.plugin.installed ? 'not installed here' : '',
                kind.worker ? 'the person starts each run' : '',
                REMARKS[kind.id] ?? '',
            ].filter(Boolean);
            return `${kind.id} (${kind.in.map((port) => printPort(kind.id, port)).join(', ')}) -> ${kind.out.map((port) => printPort(kind.id, port)).join(', ') || 'nothing'}${notes.length ? ` # ${notes.join(', ')}` : ''}`;
        })
        .join('\n');
}

export interface PlannedEdit {
    /** What the engine is asked for, layout lines included. */
    lines: string[];
    /** The nodes it adds, by the ids they get. */
    added: string[];
    /** Every node it touches that will be there after it. */
    touched: string[];
    /** Names it had to change, as `asked -> given`. */
    renamed: string[];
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
}

/** The lines for an edit written as patch text, or why it is none. */
export function planEdit(model: CoreModel, claimed: ReadonlySet<string>, text: string, place: EditPlace): PlannedEdit | { refused: string } {
    const ops: CoreOp[] = [];
    for (const [i, raw] of text.split('\n').entries()) {
        const line = raw.trim();
        if (!line) continue;
        try {
            const op = parseOp(line);
            if (op) ops.push(op);
        } catch {
            return { refused: `line ${i + 1} is not an op: ${line}\nAn op is: node <id> <kind> port=value ... | wire <node.out> -> <node.in> | unwire <node.in> | set <node.port> <value> | unset <node.port> | kind <id> <kind> | del <id>` };
        }
    }
    if (!ops.length) return { refused: 'the edit holds no line' };

    const names = new Map<string, string>();
    const taken = new Set(claimed);
    const removed = new Set(ops.flatMap((op) => (op.op === 'del' ? [op.id] : [])));
    for (const op of ops) {
        if (op.op !== 'node') continue;
        if (names.has(op.id)) return { refused: `two nodes of the edit are named ${op.id}` };
        if (!model.kinds.has(op.kind)) return { refused: `there is no kind ${op.kind}${nearest(op.kind, model.kinds)}` };
        const free = !model.patch.nodes.has(op.id) && !model.layout.nodes.has(op.id) && !taken.has(op.id);
        // An id is in use until the engine took its `del`, so a node put in another's place gets a name of its own too.
        const id = free ? op.id : freeName(model, op.id, taken);
        taken.add(id);
        names.set(op.id, id);
    }
    const named = (ref: string) => {
        const [id, port] = splitRef(ref);
        return `${names.get(id) ?? id}.${port}`;
    };

    const lines: string[] = [];
    const touched = new Set<string>();
    const wires = new Map(model.patch.wires);
    const touch = (ref: string) => touched.add(splitRef(ref)[0]);
    for (const [i, op] of ops.entries()) {
        switch (op.op) {
            case 'node': {
                const id = names.get(op.id)!;
                lines.push(printOp({ ...op, id, sets: op.sets.map(([port, value]) => [port, wholeBlobs(model, value)]) }));
                touched.add(id);
                break;
            }
            case 'wire': {
                const to = named(op.to);
                const from = named(op.from);
                if (wires.get(to) === from) break;
                if (wires.has(to)) lines.push(`unwire ${to}`);
                wires.set(to, from);
                lines.push(printOp({ op: 'wire', from, to }));
                touch(to);
                touch(from);
                break;
            }
            case 'unwire': {
                const to = named(op.to);
                if (!wires.delete(to)) break;
                lines.push(`unwire ${to}`);
                touch(to);
                break;
            }
            case 'set':
                lines.push(printOp({ op: 'set', ref: named(op.ref), value: wholeBlobs(model, op.value) }));
                touch(named(op.ref));
                break;
            case 'unset':
                lines.push(printOp({ op: 'unset', ref: named(op.ref) }));
                touch(named(op.ref));
                break;
            case 'kind':
                if (!model.kinds.has(op.kind)) return { refused: `there is no kind ${op.kind}${nearest(op.kind, model.kinds)}` };
                // The engine drops the wires that do not fit the new kind. One that a later line
                // is about goes first, so that what that line asks for does not hang on it.
                for (const later of ops.slice(i + 1)) {
                    if (later.op !== 'wire' && later.op !== 'unwire') continue;
                    const to = named(later.to);
                    const ends = wires.has(to) ? [to, wires.get(to)!].map((ref) => splitRef(ref)[0]) : [];
                    if (!ends.includes(names.get(op.id) ?? op.id)) continue;
                    wires.delete(to);
                    lines.push(`unwire ${to}`);
                }
                lines.push(printOp({ ...op, id: names.get(op.id) ?? op.id }));
                touched.add(names.get(op.id) ?? op.id);
                break;
            case 'del':
                if (!model.patch.nodes.has(op.id)) return { refused: `there is no node ${op.id}` };
                lines.push(...deleteLines(model, [op.id]));
                for (const [to, from] of [...wires]) if (splitRef(to)[0] === op.id || splitRef(from)[0] === op.id) wires.delete(to);
                break;
        }
    }
    for (const id of removed) touched.delete(id);

    const added = [...names.values()];
    const kinds = new Map(ops.flatMap((op) => (op.op === 'node' ? [[names.get(op.id)!, op.kind] as const] : [])));
    for (const [id, at] of placeNew(model, added, kinds, wires, removed, place)) lines.push(`layout node ${id} place x=${Math.round(at.x)} y=${Math.round(at.y)}`);
    return { lines, added, touched: [...touched], renamed: [...names].flatMap(([asked, given]) => (asked === given ? [] : [`${asked} -> ${given}`])) };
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

interface Box extends Position {
    width: number;
    height: number;
}

/** Room left between two nodes side by side, and one above the other. */
const BESIDE = 70;
const BELOW = 32;

/**
 * Places for new nodes: right of what feeds them, else left of what they
 * feed, else where the person pointed, else under everything. When that place
 * is taken or out of sight, the nearest free one in sight; and when there is
 * none, down until they cover nothing. What is on the canvas already never moves.
 */
function placeNew(
    model: CoreModel,
    added: readonly string[],
    kinds: ReadonlyMap<string, string>,
    wires: ReadonlyMap<string, string>,
    removed: ReadonlySet<string>,
    place: EditPlace,
): Map<string, Position> {
    const boxes = new Map<string, Box>();
    for (const [id, node] of model.patch.nodes) {
        const at = place.placeOf(id);
        if (at && !removed.has(id)) boxes.set(id, { ...at, ...(place.sizeOf?.(id) ?? nodeSize(model, node.kind, id)) });
    }
    const feeds = new Map<string, string[]>(added.map((id) => [id, []]));
    const fed = new Map<string, string[]>(added.map((id) => [id, []]));
    for (const [to, from] of wires) {
        const [target] = splitRef(to);
        const [source] = splitRef(from);
        feeds.get(target)?.push(source);
        fed.get(source)?.push(target);
    }
    const sizes = new Map(added.map((id) => [id, nodeSize(model, kinds.get(id)!)]));
    const under = Math.max(0, ...[...boxes.values()].map((box) => box.y + box.height + BELOW));
    const start = place.at ?? { x: Math.min(40, ...[...boxes.values()].map((box) => box.x)), y: boxes.size ? under : 40 };
    const placed = new Map<string, Position>();
    const covered = (box: Box) => [...boxes.values()].find((other) => box.x < other.x + other.width + 24 && other.x < box.x + box.width + 24 && box.y < other.y + other.height + BELOW && other.y < box.y + box.height + BELOW);
    const settle = (id: string, at: Position) => {
        const size = sizes.get(id)!;
        const seen = place.view && nearestFree(at, size, place.view, covered);
        const box: Box = { ...(seen ?? at), ...size };
        for (let other = covered(box); other; other = covered(box)) box.y = other.y + other.height + BELOW;
        boxes.set(id, box);
        placed.set(id, { x: box.x, y: box.y });
    };
    const left = new Set(added);
    while (left.size) {
        // What everything it hears is placed for, first; a loop is broken by the first that is left.
        const ready = [...left].find((id) => feeds.get(id)!.every((from) => !left.has(from))) ?? [...left][0]!;
        left.delete(ready);
        const size = sizes.get(ready)!;
        const sources = feeds.get(ready)!.flatMap((id) => boxes.get(id) ?? []);
        if (sources.length) {
            settle(ready, { x: Math.max(...sources.map((box) => box.x + box.width)) + BESIDE, y: Math.min(...sources.map((box) => box.y)) });
            continue;
        }
        // The way to a node that is on the canvas already, through new ones.
        const way = wayDown(ready, fed, boxes, sizes);
        settle(ready, way ? { x: way.x - size.width - BESIDE, y: way.y } : start);
    }
    return placed;
}

/** How finely the canvas in sight is searched, and how far from its edge a node stays. */
const SEARCH_STEP = 20;
const EDGE = 16;

/** The free place in sight nearest to `at`, or null when there is none. To the left counts double: sound goes to the right. */
function nearestFree(at: Position, size: { width: number; height: number }, view: NonNullable<EditPlace['view']>, covered: (box: Box) => unknown): Position | null {
    const right = view.right - EDGE - size.width;
    const bottom = view.bottom - EDGE - size.height;
    const within = (value: number, from: number, to: number) => Math.max(from, Math.min(to, value));
    if (right < view.left + EDGE || bottom < view.top + EDGE) return null;
    const wish = { x: within(at.x, view.left + EDGE, right), y: within(at.y, view.top + EDGE, bottom) };
    let best: Position | null = null;
    let least = Infinity;
    const look = (x: number, y: number) => {
        const far = Math.max(x - at.x, (at.x - x) * 2) + Math.abs(y - at.y);
        if (far >= least || covered({ x, y, ...size })) return;
        least = far;
        best = { x, y };
    };
    look(wish.x, wish.y);
    if (best) return best;
    for (let x = view.left + EDGE; x <= right; x += SEARCH_STEP) {
        for (let y = view.top + EDGE; y <= bottom; y += SEARCH_STEP) look(x, y);
    }
    return best;
}

/** Where the new nodes between `id` and the nearest placed node it leads to would begin, or null when it leads to none. */
function wayDown(id: string, fed: ReadonlyMap<string, readonly string[]>, boxes: ReadonlyMap<string, Box>, sizes: ReadonlyMap<string, { width: number }>): Position | null {
    let front = [{ id, back: 0 }];
    const seen = new Set([id]);
    while (front.length) {
        const next: typeof front = [];
        for (const step of front) {
            for (const target of fed.get(step.id) ?? []) {
                const box = boxes.get(target);
                if (box) return { x: box.x - step.back, y: box.y };
                if (seen.has(target)) continue;
                seen.add(target);
                next.push({ id: target, back: step.back + (sizes.get(target)?.width ?? 0) + BESIDE });
            }
        }
        front = next;
    }
    return null;
}
