/**
 * What a project holds at one moment: its patch, its layout, its song and
 * what is inside its groups, as the engine's own lines make them. A step is
 * a list of such lines (`recipe.ts`).
 *
 * Lines are taken leniently: one about something that is not there does
 * nothing. That is what lets the later steps apply again on top of an
 * earlier one that changed.
 *
 * A node here is never changed in place, so two states share the nodes they
 * have in common, and holding many moments of a long song costs little.
 */

import { portLine } from '../core/coreGroups';
import { emptyDoc, formatNumber, parseConst, parseOp, printOp, sameConst, splitRef, unquoteText, type CoreDoc, type CoreNode, type Kind } from '../core/protocol';

interface InsideState {
    patch: CoreDoc;
    layout: CoreDoc;
    /** Its ports as its manifest writes them, by side and name (`in cutoff`). */
    ports: Map<string, string>;
}

export interface State {
    patch: CoreDoc;
    layout: CoreDoc;
    song: CoreDoc;
    insides: Map<string, InsideState>;
}

export const emptyState = (): State => ({ patch: emptyDoc(), layout: emptyDoc(), song: emptyDoc(), insides: new Map() });

const forkDoc = (doc: CoreDoc): CoreDoc => ({ nodes: new Map(doc.nodes), wires: new Map(doc.wires) });
/** A state of its own to go on from; the nodes are shared. */
export const fork = (state: State): State => ({
    patch: forkDoc(state.patch), layout: forkDoc(state.layout), song: forkDoc(state.song),
    insides: new Map([...state.insides].map(([kind, inside]) => [kind, { patch: forkDoc(inside.patch), layout: forkDoc(inside.layout), ports: new Map(inside.ports) }])),
});

/** The documents of a session, which changes them in place: what is taken from them is copied. */
export interface Docs {
    patch: CoreDoc;
    layout: CoreDoc;
    song: CoreDoc;
    insides: ReadonlyMap<string, { patch: CoreDoc; layout: CoreDoc }>;
    kinds: ReadonlyMap<string, Kind>;
}

function portsOf(kind: Kind | undefined): Map<string, string> {
    const ports = new Map<string, string>();
    for (const side of ['in', 'out'] as const) {
        for (const port of kind?.[side] ?? []) if (port.inside?.length) ports.set(`${side} ${port.name}`, portLine(side, port.name, port, port.inside));
    }
    return ports;
}

/** The inside of one kind as the session holds it now. Read it, do not keep it. */
export const insideNow = (docs: Docs, kind: string): InsideState | undefined => {
    const inside = docs.insides.get(kind);
    return inside && { ...inside, ports: portsOf(docs.kinds.get(kind)) };
};

/** The session's documents as a state. Read it, do not keep it: {@link fork} shares its nodes. */
export const stateNow = (docs: Docs): State => ({
    patch: docs.patch, layout: docs.layout, song: docs.song,
    insides: new Map([...docs.insides.keys()].map((kind) => [kind, insideNow(docs, kind)!])),
});

// ---- taking lines ------------------------------------------------------------

function put(doc: CoreDoc, ref: string, value: string | undefined): boolean {
    const [id, port] = splitRef(ref);
    const node = doc.nodes.get(id);
    if (!node || (value === undefined && !node.sets.has(port))) return false;
    const sets = new Map(node.sets);
    if (value === undefined) sets.delete(port);
    else sets.set(port, value);
    doc.nodes.set(id, { kind: node.kind, sets });
    return true;
}

const numberIn = (text: string | undefined): number | null => {
    if (text === undefined) return null;
    try {
        const value = parseConst(text);
        return value.type === 'number' ? value.value : null;
    } catch {
        return null;
    }
};

/** `move <node.port> <from> <to>`: as far as it was moved then, from where it is now. */
function move(doc: CoreDoc, line: string): boolean {
    const [, ref = '', from = '', to = ''] = line.split(' ');
    const [id, port] = splitRef(ref);
    const now = doc.nodes.get(id)?.sets.get(port);
    const [is, was, will] = [numberIn(now), numberIn(from), numberIn(to)];
    if (is === null || was === null || will === null || sameConst(now, from)) return put(doc, ref, to);
    return put(doc, ref, formatNumber(is + will - was));
}

function takeOp(doc: CoreDoc, line: string): boolean {
    if (line.startsWith('move ')) return move(doc, line);
    const op = parseOp(line);
    switch (op?.op) {
        case 'node': {
            const had = doc.nodes.get(op.id);
            doc.nodes.set(op.id, { kind: op.kind, sets: new Map([...(had?.sets ?? []), ...op.sets]) });
            return true;
        }
        case 'del': {
            if (!doc.nodes.delete(op.id)) return false;
            for (const [to, from] of doc.wires) if (splitRef(to)[0] === op.id || splitRef(from)[0] === op.id) doc.wires.delete(to);
            return true;
        }
        case 'wire':
            if (!doc.nodes.has(splitRef(op.from)[0]) || !doc.nodes.has(splitRef(op.to)[0])) return false;
            doc.wires.set(op.to, op.from);
            return true;
        case 'unwire':
            return doc.wires.delete(op.to);
        case 'set':
            return put(doc, op.ref, op.value);
        case 'unset':
            return put(doc, op.ref, undefined);
        case 'kind': {
            const node = doc.nodes.get(op.id);
            if (node) doc.nodes.set(op.id, { kind: op.kind, sets: node.sets });
            return node !== undefined;
        }
        default:
            return false;
    }
}

/** The document a line is about, and the line without the words that say so. */
export function levelOf(line: string): { level: 'patch' | 'layout' | 'song'; kind: string | null; op: string } {
    const inside = /^inside (\S+) (.*)$/.exec(line);
    const rest = inside?.[2] ?? line;
    const level = rest.startsWith('layout ') ? 'layout' : !inside && rest.startsWith('song ') ? 'song' : 'patch';
    return { level, kind: inside?.[1] ?? null, op: level === 'patch' ? rest : rest.slice(level.length + 1) };
}

/** Take one line into a state. False when it is about something that is not there. */
export function take(state: State, line: string): boolean {
    const { level, kind, op } = levelOf(line);
    if (kind === null) return takeOp(state[level], op);
    const inside = state.insides.get(kind);
    if (!inside || level === 'song') return false;
    const port = level === 'patch' ? /^(remove )?(in|out) (\S+)/.exec(op) : null;
    if (!port) return takeOp(inside[level], op);
    const name = `${port[2]} ${port[3]}`;
    if (port[1]) return inside.ports.delete(name);
    inside.ports.set(name, op);
    return true;
}

/** What a node of the song plays on, shows or belongs to: without that it cannot be. */
const HANGS_ON = ['of', 'track', 'source'];

/**
 * A state with what of the song hangs loose in `is`, the project as it is: a
 * clip somebody took the track from. No step says so, so none takes it away.
 */
export function withLoose(state: State, is: State): State {
    const firm = settled(fork({ ...is, insides: new Map() })).song.nodes;
    for (const [id, node] of is.song.nodes) if (!firm.has(id) && !state.song.nodes.has(id)) state.song.nodes.set(id, node);
    return state;
}

/** Take away what hangs on something that is gone: a clip whose track is not there, a place for no card. */
export function settled(state: State): State {
    const { nodes } = state.song;
    for (let again = true; again;) {
        again = false;
        for (const [id, node] of nodes) {
            if (!HANGS_ON.some((port) => node.sets.has(port) && !nodes.has(unquoteText(node.sets.get(port)!)))) continue;
            nodes.delete(id);
            again = true;
        }
    }
    return state;
}

// ---- what differs --------------------------------------------------------------

/** Two that hold the same, however their numbers are written. */
const same = (a: CoreNode, b: CoreNode): boolean =>
    a === b || (a.kind === b.kind && a.sets.size === b.sets.size && [...a.sets].every(([port, value]) => b.sets.has(port) && sameConst(value, b.sets.get(port))));

interface Differs { away: string[]; come: string[]; wires: string[] }

/**
 * The lines from one document to another: what goes away first, then what
 * comes and changes, then the wires. A node of another kind is given that
 * kind, or with `remake` is taken away and made anew, which an engine takes
 * whatever its old wires and values were.
 */
function docDiffers(from: CoreDoc, to: CoreDoc, remake: boolean, said: (id: string, port: string, was: string | undefined, value: string) => string): Differs {
    const [away, come, wires]: string[][] = [[], [], []];
    const remade = new Set<string>();
    for (const [id, had] of from.nodes) {
        const want = to.nodes.get(id);
        if (want && (want.kind === had.kind || !remake)) continue;
        remade.add(id);
        away.push(`del ${id}`);
    }
    const gone = (ref: string) => remade.has(splitRef(ref)[0]);
    const cut: string[] = [];
    for (const [end, by] of from.wires) if (to.wires.get(end) !== by && !gone(end) && !gone(by)) cut.push(`unwire ${end}`);
    for (const [id, want] of to.nodes) {
        const had = remade.has(id) ? undefined : from.nodes.get(id);
        if (!had) {
            come.push(printOp({ op: 'node', id, kind: want.kind, sets: [...want.sets] }));
            continue;
        }
        if (same(had, want)) continue;
        if (had.kind !== want.kind) come.push(`kind ${id} ${want.kind}`);
        for (const port of had.sets.keys()) if (!want.sets.has(port)) come.push(`unset ${id}.${port}`);
        for (const [port, value] of want.sets) if (!sameConst(had.sets.get(port), value)) come.push(said(id, port, had.sets.get(port), value));
    }
    for (const [end, by] of to.wires) if (from.wires.get(end) !== by || gone(end) || gone(by)) wires.push(`wire ${by} -> ${end}`);
    return { away: [...cut, ...away], come, wires };
}

const set = (id: string, port: string, _was: string | undefined, value: string) => `set ${id}.${port} ${value}`;
/** What is moved, not set to: the later step then moves on from wherever the earlier ones left it. */
const MOVES: Record<string, ReadonlySet<string>> = { song: new Set(['at', 'len', 'key', 'end']), layout: new Set(['x', 'y']) };
const moved = (level: string) => (id: string, port: string, was: string | undefined, value: string) =>
    (MOVES[level]?.has(port) && numberIn(was) !== null && numberIn(value) !== null ? `move ${id}.${port} ${was} ${value}` : set(id, port, was, value));

/**
 * The lines that lead from one state to another. `asked` writes them as the
 * engine is asked for them; without it they are a step's, where a move is
 * kept as how far it went.
 */
export function differs(from: State, to: State, asked = false): string[] {
    const by = (level: string) => (asked ? set : moved(level));
    const patch = docDiffers(from.patch, to.patch, asked, set);
    const insides = [...to.insides].flatMap(([kind, want]) => {
        const had = from.insides.get(kind);
        if (!had) return [];
        const inner = docDiffers(had.patch, want.patch, asked, set);
        const places = docDiffers(had.layout, want.layout, asked, by('layout'));
        // A port goes before what it leads to, and comes after it.
        return [
            ...[...had.ports.keys()].filter((port) => !want.ports.has(port)).map((port) => `remove ${port}`),
            ...inner.away, ...inner.come, ...inner.wires,
            ...[...want.ports].filter(([port, line]) => had.ports.get(port) !== line).map(([, line]) => line),
            ...[...places.away, ...places.come].map((line) => `layout ${line}`),
        ].map((line) => `inside ${kind} ${line}`);
    });
    const layout = docDiffers(from.layout, to.layout, asked, by('layout'));
    const song = docDiffers(from.song, to.song, asked, by('song'));
    return [
        ...patch.away, ...insides, ...patch.come, ...patch.wires,
        ...[...layout.away, ...layout.come].map((line) => `layout ${line}`),
        ...[...song.away, ...song.come].map((line) => `song ${line}`),
    ];
}

/** A state as the lines that make it out of nothing. */
export const linesOf = (state: State): string[] => differs(emptyState(), state, true);

/** The lines that make the inside of a kind out of an empty one. */
export function insideLines(kind: string, inside: InsideState): string[] {
    const none = { ...emptyState(), insides: new Map([[kind, { patch: emptyDoc(), layout: emptyDoc(), ports: new Map<string, string>() }]]) };
    return differs(none, { ...emptyState(), insides: new Map([[kind, inside]]) }, true);
}

export const emptyInside = (): InsideState => ({ patch: emptyDoc(), layout: emptyDoc(), ports: new Map() });
