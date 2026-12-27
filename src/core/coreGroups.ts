/**
 * Groups on the core: going inside a kind made of a patch, as the old app went
 * inside a container.
 *
 * A group is a kind made of a patch kept in the kinds folder beside the patch
 * (`group <kind> <node> <members...>` in the engine, `core/README.md`,
 * "Groups"). The graph store shows it the way the old app showed a container:
 * the node is a `container` card, and its children are the nodes of the patch
 * inside, with an Inputs and an Outputs panel for the kind's ports.
 *
 * Pure functions only. Shape decisions:
 * - a node inside is `<holder>/<id>` in the store, where the holder is the
 *   store id of the node it is inside: `g/lp` is the node `lp` inside the
 *   node `g`, `g/h/lp` one level further. A core name never holds `/`, and
 *   the engine names the nodes it runs the same way, so `g/lp.level` is
 *   watched and fired as it is;
 * - what is inside belongs to the KIND, not to the node: two nodes of one
 *   group kind show the same inside, and an edit inside either is an edit of
 *   the kind (`inside <kind> <op>`);
 * - the panels are `<holder>/:inputs` and `<holder>/:outputs` (a name the core
 *   never makes). A port of the kind is a socket on its panel; the cable from
 *   it is the port's lead (`-> node.port`), and dragging a cable to a panel's
 *   empty slot makes a port.
 */

import type { Connection, GraphNode, PortDefinition, Position } from '../engine/types';
import type { CoreInside } from './CoreSession';
import { isKeptFree } from './keptFree';
import { formatNumber, parseConst, printConst, splitRef, words, type CoreDoc, type Kind, type KindPort } from './protocol';
import { categoryOf, connectionTypeOf, drivenByNode, givenName, kindTitle, nodeSize, projectGraph, type CoreModel, type CoreOverlay, type GraphSlice } from './projection';
import { corePortName } from './nodeKeys';
import { isSwitch } from './passes';

/** The Inputs panel's name inside a holder. */
export const PANEL_IN = ':inputs';
/** The Outputs panel's name inside a holder. */
export const PANEL_OUT = ':outputs';
/** The empty slot of each panel: a cable landing on it makes a port (`isEmptyPort`). */
const EMPTY_IN = 'empty-in';
const EMPTY_OUT = 'empty-out';
/** How deep the store shows groups inside groups. */
const MOST_DEPTH = 8;

/** The kinds the group command makes: `group.1`, `group.2`, ... */
export const GROUP_PREFIX = 'group.';

/** Whether a kind is drawn as a container: a kind made of a patch that a group made. */
export function isGroupKind(kind: Kind | undefined): boolean {
    return Boolean(kind?.patch && kind.id.startsWith(GROUP_PREFIX));
}

/** A group kind no kind has: `group.1`, then `group.2` and so on. */
export function freeGroupKind(kinds: ReadonlyMap<string, Kind>, reserved: ReadonlySet<string> = new Set()): string {
    let n = 1;
    const taken = (kind: string) => kinds.has(kind) || reserved.has(kind) || isKeptFree(kind);
    while (taken(`${GROUP_PREFIX}${n}`)) n++;
    return `${GROUP_PREFIX}${n}`;
}

/** Where a store id lives: inside which holder, and its own name there. */
export function splitStoreId(id: string): { holder: string | null; local: string } {
    const at = id.lastIndexOf('/');
    return at < 0 ? { holder: null, local: id } : { holder: id.slice(0, at), local: id.slice(at + 1) };
}

/** One level of the store: the root patch, or the patch inside a kind. */
export interface Scope {
    /** The kind whose inside this is; null at the root. */
    kind: string | null;
    /** The store id of the node this level is inside; null at the root. */
    holder: string | null;
    /** What store ids at this level start with (`g/`), empty at the root. */
    prefix: string;
    /** The level as a model the projection's functions read. */
    model: CoreModel;
}

/** The level inside a holder (a store id), or null when it is not read yet or there is none. */
export function scopeOf(root: CoreModel, insides: ReadonlyMap<string, CoreInside>, holder: string | null): Scope | null {
    if (holder === null) return { kind: null, holder: null, prefix: '', model: root };
    let doc: CoreDoc = root.patch;
    let found: Scope | null = null;
    for (const name of holder.split('/')) {
        const node = doc.nodes.get(name);
        const inside = node ? insides.get(node.kind) : undefined;
        if (!node || !inside) return null;
        found = { kind: node.kind, holder, prefix: `${holder}/`, model: { kinds: root.kinds, patch: inside.patch, layout: inside.layout, within: node.kind } };
        doc = inside.patch;
    }
    return found;
}

/** Where a node of this store id is written: the document, its name there, and what a line on it begins with. Null while that is not read. */
export function writtenAt({ patch, insides }: { patch: CoreDoc; insides: ReadonlyMap<string, CoreInside> }, node: string): { doc: CoreDoc; local: string; within: string } | null {
    const { holder, local } = splitStoreId(node);
    let [doc, within] = [patch, ''];
    for (const name of holder?.split('/') ?? []) {
        const kind = doc.nodes.get(name)?.kind;
        const inside = kind === undefined ? undefined : insides.get(kind);
        if (!inside) return null;
        [doc, within] = [inside.patch, `inside ${kind} `];
    }
    return { doc, local, within };
}

/** Whether an input of the group `id` is a knob on its front: a value no cable brings. */
const onFront = (level: CoreModel, id: string, port: KindPort): boolean => port.flow === 'value' && !level.patch.wires.has(`${id}.${port.name}`);

/**
 * The knob on the front of the group around it that turns the input `input` of
 * the node `node` (a store id), or null: what that input holds itself is not
 * heard then.
 */
export function frontOf(root: CoreModel, insides: ReadonlyMap<string, CoreInside>, node: string, input: string): { node: string; port: string } | null {
    const { holder, local } = splitStoreId(node);
    if (holder === null) return null;
    const around = splitStoreId(holder);
    const level = scopeOf(root, insides, around.holder)?.model;
    const kind = level?.kinds.get(level.patch.nodes.get(around.local)?.kind ?? '');
    const port = kind?.in.find(({ inside }) => inside?.includes(`${local}.${input}`));
    return level && port && onFront(level, around.local, port) ? { node: holder, port: port.name } : null;
}

/** Op lines of a level as the engine is asked for them: inside a kind they go through `inside <kind>`. */
export function scopedLines(kind: string | null, lines: readonly string[]): string[] {
    if (kind === null) return [...lines];
    return lines.map((line) => `inside ${kind} ${line}`);
}

/** The kinds made of a patch a document uses, and those inside them that are read: what to read next. */
export function patchKindsIn(doc: CoreDoc, kinds: ReadonlyMap<string, Kind>): string[] {
    const found = new Set<string>();
    for (const node of doc.nodes.values()) if (kinds.get(node.kind)?.patch) found.add(node.kind);
    return [...found];
}

// ============================================================================
// Ports of a group
// ============================================================================

const isValueInput = (port: KindPort) => port.flow === 'value' && (port.type === 'number' || port.type === 'colour' || port.type === 'text');

/** A port's default as a manifest writes it. */
function defaultText(port: KindPort, written?: string): string | undefined {
    if (written !== undefined) return written;
    const value = port.default;
    if (value === undefined || value === null) return port.type === 'number' ? '0' : port.type === 'text' ? '""' : undefined;
    if (typeof value === 'number') return formatNumber(value);
    if (typeof value === 'string') return printConst({ type: 'text', value });
    if (Array.isArray(value) && value.length === 4) return printConst({ type: 'colour', value: value as [number, number, number, number] });
    return undefined;
}

/**
 * A port line of a kind made of a patch, as `kind.oj` writes it:
 * `in cutoff value number default=800 min=20 max=20000 unit=Hz -> lp.cutoff`,
 * `out audio stream audio <- lp.audio`. `like` is the port it copies its
 * flow, type, range and unit from; `written` a constant to start from.
 */
export function portLine(side: 'in' | 'out', name: string, like: KindPort, leads: readonly string[], written?: string): string {
    const words = [side, name, like.flow, like.type];
    if (side === 'in' && isValueInput(like)) {
        const value = defaultText(like, written);
        if (value !== undefined) words.push(`default=${value}`);
        if (like.min !== undefined && Number.isFinite(like.min)) words.push(`min=${formatNumber(like.min)}`);
        if (like.max !== undefined && Number.isFinite(like.max)) words.push(`max=${formatNumber(like.max)}`);
        if (like.unit && !/\s/.test(like.unit)) words.push(`unit=${like.unit}`);
    }
    words.push(side === 'in' ? '->' : '<-', ...leads);
    return words.join(' ');
}

/** A group's kind as a line inside it leaves it: a port written ({@link portLine}) or taken away; any other line changes none. */
export function kindAfter(kind: Kind, line: string): Kind {
    const [op, name, flow, type, ...more] = words(line);
    if (op === 'remove' && (name === 'in' || name === 'out')) return { ...kind, [name]: kind[name].filter((port) => port.name !== flow) };
    if (op !== 'in' && op !== 'out') return kind;
    const arrow = more.indexOf(op === 'in' ? '->' : '<-');
    const said = new Map(more.slice(0, arrow).map((word) => [word.slice(0, word.indexOf('=')), word.slice(word.indexOf('=') + 1)]));
    const number = (key: string) => (said.has(key) ? { [key]: Number(said.get(key)) } : {});
    const start = said.has('default') ? parseConst(said.get('default')!) : null;
    const port = {
        name, flow, type, ...number('min'), ...number('max'),
        ...(start && 'value' in start ? { default: start.value } : {}),
        ...(said.has('unit') ? { unit: said.get('unit') } : {}),
        inside: more.slice(arrow + 1),
    } as KindPort;
    const known = kind[op].some((one) => one.name === name);
    return { ...kind, [op]: known ? kind[op].map((one) => (one.name === name ? port : one)) : [...kind[op], port] };
}

/**
 * A port name the kind's side does not have yet: the name, then `name2`,
 * `name3`. Taken as the engine takes it, which tells two ports of a kind
 * apart only beyond case and punctuation (`Audio` is `audio`).
 */
export function freePortName(kind: Kind, side: 'in' | 'out', base: string): string {
    const fold = (name: string) => name.toUpperCase().replace(/[^A-Z0-9]/g, '_');
    const taken = new Set((side === 'in' ? kind.in : kind.out).map((port) => fold(port.name)));
    const clean = base.replace(/[^A-Za-z0-9_-]/g, '_') || 'port';
    let name = clean;
    for (let n = 2; taken.has(fold(name)); n++) name = `${clean}${n}`;
    return name;
}

/** The port of a node's kind at a level. */
function portOfNode(model: CoreModel, ref: string, side: 'in' | 'out'): KindPort | undefined {
    const [node, port] = splitRef(ref);
    const kind = model.kinds.get(model.patch.nodes.get(node)?.kind ?? '');
    return (side === 'in' ? kind?.in : kind?.out)?.find((p) => p.name === port);
}

/**
 * Where nodes of a kind are used, and how each holds a port of it: the lines
 * that let go of the port (a wire, a constant, a port of an enclosing group
 * leading to it) and those that take it back under another name. Looked at in
 * the root patch and in every inside read.
 *
 * A port of an enclosing group that leads to it is written again without that
 * lead first; one left leading nowhere is taken away, with its own uses, and
 * after a rename put back leading to the new name, its uses taken back too.
 */
export function portUses(
    root: CoreModel,
    insides: ReadonlyMap<string, CoreInside>,
    kind: string,
    side: 'in' | 'out',
    port: string,
    renamed?: string,
    depth = 0,
): { before: string[]; after: string[] } {
    const before: string[] = [];
    const after: string[] = [];
    // Ports of the groups that hold nodes of this kind, leading to this port.
    const enclosingBefore: string[] = [];
    const enclosingAfter: string[] = [];
    for (const [outer, inside] of depth < MOST_DEPTH ? insides : []) {
        const spec = root.kinds.get(outer);
        if (!spec) continue;
        const held = new Map<string, string>();
        for (const [id, node] of inside.patch.nodes) if (node.kind === kind) held.set(`${id}.${port}`, `${id}.${renamed ?? port}`);
        if (!held.size) continue;
        for (const outerPort of side === 'in' ? spec.in : spec.out) {
            const leads = outerPort.inside ?? [];
            if (!leads.some((lead) => held.has(lead))) continue;
            const kept = leads.filter((lead) => !held.has(lead));
            const back = leads.map((lead) => held.get(lead) ?? lead);
            if (kept.length) {
                enclosingBefore.push(`inside ${outer} ${portLine(side, outerPort.name, outerPort, kept)}`);
                if (renamed) enclosingAfter.push(`inside ${outer} ${portLine(side, outerPort.name, outerPort, back)}`);
                continue;
            }
            // Leading nowhere: taken away with what holds it, and put back after a rename.
            const uses = portUses(root, insides, outer, side, outerPort.name, renamed ? outerPort.name : undefined, depth + 1);
            enclosingBefore.push(...uses.before, `inside ${outer} remove ${side} ${outerPort.name}`);
            if (renamed) enclosingAfter.push(`inside ${outer} ${portLine(side, outerPort.name, outerPort, back)}`, ...uses.after);
        }
    }
    const levels: Array<[string | null, CoreDoc]> = [[null, root.patch], ...[...insides].map(([k, inside]): [string, CoreDoc] => [k, inside.patch])];
    for (const [level, doc] of levels) {
        const less: string[] = [];
        const more: string[] = [];
        for (const [id, node] of doc.nodes) {
            if (node.kind !== kind) continue;
            if (side === 'in') {
                const from = doc.wires.get(`${id}.${port}`);
                if (from) {
                    less.push(`unwire ${id}.${port}`);
                    if (renamed) more.push(`wire ${from} -> ${id}.${renamed}`);
                }
                const value = node.sets.get(port);
                if (value !== undefined) {
                    less.push(`unset ${id}.${port}`);
                    if (renamed) more.push(`set ${id}.${renamed} ${value}`);
                }
            } else {
                for (const [to, from] of doc.wires) {
                    if (from !== `${id}.${port}`) continue;
                    less.push(`unwire ${to}`);
                    if (renamed) more.push(`wire ${id}.${renamed} -> ${to}`);
                }
            }
        }
        before.push(...scopedLines(level, less));
        after.push(...scopedLines(level, more));
    }
    return { before: [...before, ...enclosingBefore], after: [...enclosingAfter, ...after] };
}

/** Lines that take a port of a group away, letting go of it where nodes of the kind hold it first. */
function removePortLines(root: CoreModel, insides: ReadonlyMap<string, CoreInside>, kind: string, side: 'in' | 'out', port: string): string[] {
    return [...portUses(root, insides, kind, side, port).before, `inside ${kind} remove ${side} ${port}`];
}

/**
 * Lines that give a port of a group a new name, everything that held it
 * holding it again: let go, take the old line away, write the new one, take
 * hold again. Refused (null) when the name is taken or not a name.
 */
export function renamePortLines(root: CoreModel, insides: ReadonlyMap<string, CoreInside>, kind: Kind, side: 'in' | 'out', port: string, wanted: string): string[] | null {
    const spec = (side === 'in' ? kind.in : kind.out).find((p) => p.name === port);
    // A port's name is one word: what a person types with spaces gets underscores.
    const name = wanted.trim().replace(/\s+/g, '_');
    if (!spec || !/^[A-Za-z0-9_-]+$/.test(name)) return null;
    if (name === port) return [];
    if ((side === 'in' ? kind.in : kind.out).some((p) => p.name === name)) return null;
    const uses = portUses(root, insides, kind.id, side, port, name);
    return [
        ...uses.before,
        `inside ${kind.id} remove ${side} ${port}`,
        `inside ${kind.id} ${portLine(side, name, spec, spec.inside ?? [])}`,
        ...uses.after,
    ];
}

/**
 * A cable from the Inputs panel's port (or its empty slot) to an input inside:
 * the port leads there too. From the empty slot a port is made, named after the
 * input, starting from what it holds now. What was wired into the input inside
 * is let go first: an input listens to one thing. `instead` is a lead of the
 * port this one takes the place of (a cable's end moved from one input inside
 * to another): the port is written once, its uses outside kept. `named`: the
 * port is not there yet and gets this name.
 */
export function leadInLines(level: Scope, kind: Kind, port: string, to: string, instead?: string, named?: string): string[] | { refused: string } {
    const target = portOfNode(level.model, to, 'in');
    if (!target) return { refused: `there is no input ${to} inside` };
    if (kind.in.some((p) => p.name !== port && p.inside?.includes(to))) return { refused: `${to} is led to by another input of the group already` };
    const lines: string[] = [];
    if (level.model.patch.wires.has(to)) lines.push(`inside ${kind.id} unwire ${to}`);
    if (named !== undefined || port === EMPTY_IN) {
        const [node, input] = splitRef(to);
        const name = freePortName(kind, 'in', named ?? input);
        const written = level.model.patch.nodes.get(node)?.sets.get(input);
        lines.push(`inside ${kind.id} ${portLine('in', name, target, [to], written)}`);
        return lines;
    }
    const spec = kind.in.find((p) => p.name === port);
    if (!spec) return { refused: `${kind.id} has no input '${port}'` };
    const kept = (spec.inside ?? []).filter((lead) => lead !== instead);
    if (kept.includes(to) && kept.length === (spec.inside ?? []).length) return [];
    if (spec.flow !== target.flow || spec.type !== target.type) return { refused: `the input '${port}' carries ${spec.flow} ${spec.type}; ${to} hears ${target.flow} ${target.type}` };
    lines.push(`inside ${kind.id} ${portLine('in', port, spec, kept.includes(to) ? kept : [...kept, to])}`);
    return lines;
}

/**
 * A cable from an output inside to the Outputs panel's port (or its empty
 * slot): the port gives what that output gives. From the empty slot a port is
 * made, named after the output. `named`: the port is not there yet and gets
 * this name.
 */
export function leadOutLines(level: Scope, kind: Kind, port: string, from: string, named?: string): string[] | { refused: string } {
    const source = portOfNode(level.model, from, 'out');
    if (!source) return { refused: `there is no output ${from} inside` };
    if (named !== undefined || port === EMPTY_OUT) return [`inside ${kind.id} ${portLine('out', freePortName(kind, 'out', named ?? splitRef(from)[1]), source, [from])}`];
    const spec = kind.out.find((p) => p.name === port);
    if (!spec) return { refused: `${kind.id} has no output '${port}'` };
    if (spec.inside?.[0] === from) return [];
    if (spec.flow !== source.flow || spec.type !== source.type) return { refused: `the output '${port}' gives ${spec.flow} ${spec.type}; ${from} gives ${source.flow} ${source.type}` };
    return [`inside ${kind.id} ${portLine('out', port, spec, [from])}`];
}

/**
 * What letting go of leads does to the ports: an input that still leads
 * somewhere is written again without them, a port left leading nowhere is
 * taken away (and let go of where nodes of the kind hold it).
 */
export function dropLeadLines(
    root: CoreModel,
    insides: ReadonlyMap<string, CoreInside>,
    kind: Kind,
    drop: (side: 'in' | 'out', port: string, lead: string) => boolean,
): string[] {
    const lines: string[] = [];
    for (const side of ['in', 'out'] as const) {
        for (const port of side === 'in' ? kind.in : kind.out) {
            const leads = port.inside ?? [];
            const kept = leads.filter((lead) => !drop(side, port.name, lead));
            if (kept.length === leads.length) continue;
            if (kept.length) lines.push(`inside ${kind.id} ${portLine(side, port.name, port, kept)}`);
            else lines.push(...removePortLines(root, insides, kind.id, side, port.name));
        }
    }
    return lines;
}

/** A lead cable's id: `<holder>/:inputs.<port>><node.port>` and `<holder>/:outputs.<port>`. */
export function leadConnectionId(prefix: string, side: 'in' | 'out', port: string, lead?: string): string {
    return side === 'in' ? `${prefix}${PANEL_IN}.${port}>${lead}` : `${prefix}${PANEL_OUT}.${port}`;
}

/** A lead cable's id read back, or null when it is not one. */
export function parseLeadConnection(id: string): { holder: string; side: 'in' | 'out'; port: string; lead?: string } | null {
    const inputs = /^(.*)\/:inputs\.([^>]+)>(.+)$/.exec(id);
    if (inputs) return { holder: inputs[1]!, side: 'in', port: inputs[2]!, lead: inputs[3]! };
    const outputs = /^(.*)\/:outputs\.(.+)$/.exec(id);
    if (outputs) return { holder: outputs[1]!, side: 'out', port: outputs[2]! };
    return null;
}

// ============================================================================
// The projection, every level
// ============================================================================

/** What the store shows of groups that the files do not hold. */
export interface GroupView {
    /** The insides read, by kind. */
    insides: ReadonlyMap<string, CoreInside>;
    /** The overlay of each level: `''` for the root, the kind's id inside it. */
    overlay(level: string): CoreOverlay;
    /** Where a panel was put on this screen, by its store id (`g/:inputs`). */
    panels: ReadonlyMap<string, Position>;
}

/**
 * The name of a group nobody named, read off what is in it: what makes sound
 * there, else what its outputs come from, else everything. `Synth` for keys
 * into a synth, `Saw + Kick` for two, `Saw + 3` for more; none for an empty one.
 * A chain of effects is not its last one: it is `Effects`.
 */
function nameFromInside(kind: Kind, level: CoreModel, insides: GroupView['insides'], depth = 0): string | undefined {
    const nodes = [...level.patch.nodes];
    const sources = new Set(kind.out.flatMap((port) => port.inside ?? []).map((ref) => splitRef(ref)[0]));
    const plays = nodes.filter(([, node]) => categoryOf(level.kinds.get(node.kind)) === 'instruments');
    if (!plays.length && nodes.filter(([, node]) => categoryOf(level.kinds.get(node.kind)) === 'effects').length > 1) return 'Effects';
    const telling = [
        plays,
        nodes.filter(([id]) => sources.has(id)),
        nodes,
    ].find((some) => some.length) ?? [];
    const names = new Set(telling.flatMap(([id, node]) => {
        const spec = level.kinds.get(node.kind);
        if (!spec) return [];
        if (!isGroupKind(spec)) return [kindTitle(spec)];
        const inner = insides.get(node.kind);
        const name = givenName(level.layout, id) ?? (inner && depth < MOST_DEPTH ? nameFromInside(spec, { ...inner, kinds: level.kinds }, insides, depth + 1) : undefined);
        return name ? [name] : [];
    }));
    const [first, second] = names;
    if (!second) return first;
    return `${first} + ${names.size === 2 ? second : names.size - 1}`;
}

const panelPorts = (ports: readonly KindPort[], direction: 'input' | 'output', empty: string): PortDefinition[] => [
    ...ports.map((port): PortDefinition => ({ id: port.name, name: port.name, type: connectionTypeOf(port), direction })),
    { id: empty, name: '', type: 'universal', direction },
];

/**
 * The whole store slice: the root patch, and inside every node of a kind made
 * of a patch whose inside was read, that inside under the node's id, with its
 * two panels and the cables from them. A node of a group kind is a container
 * card; any other kind made of a patch keeps its face and can be gone into.
 */
export function projectAll(root: CoreModel, view: GroupView): GraphSlice {
    const slice = projectGraph(root, view.overlay(''));
    dressHolders(root, slice, '', view, 0);
    return slice;
}

function dressHolders(level: CoreModel, slice: GraphSlice, prefix: string, view: GroupView, depth: number): void {
    for (const [id, node] of level.patch.nodes) {
        const storeId = `${prefix}${id}`;
        const projected = slice.nodes.get(storeId);
        const kind = level.kinds.get(node.kind);
        if (!projected || !kind?.patch) continue;
        const inside = view.insides.get(node.kind);
        if (isGroupKind(kind)) {
            projected.type = 'container';
            projected.category = 'utility';
            delete projected.pluginId;
            // Not read yet: no name, rather than a wrong one for a moment.
            const name = givenName(level.layout, id) ?? (inside ? nameFromInside(kind, { ...inside, kinds: level.kinds }, view.insides) : '');
            if (name !== undefined) projected.data.displayName = name;
            else delete projected.data.displayName;
        }
        // Panels come before anything is read, so the door opens at once.
        const panels = [`${storeId}/${PANEL_IN}`, `${storeId}/${PANEL_OUT}`];
        projected.childIds = [...panels];
        projected.specialNodes = [...panels];
        if (!inside || depth >= MOST_DEPTH) continue;
        const model: CoreModel = { kinds: level.kinds, patch: inside.patch, layout: inside.layout };
        const inner = projectGraph(model, view.overlay(node.kind));
        const innerPrefix = `${storeId}/`;
        for (const [innerId, innerNode] of inner.nodes) {
            const moved: GraphNode = { ...innerNode, id: `${innerPrefix}${innerId}`, parentId: storeId };
            moved.ports = moved.ports.map((port) => (port.follows ? { ...port, follows: `${innerPrefix}${port.follows}` } : port));
            slice.nodes.set(moved.id, moved);
            projected.childIds.push(moved.id);
        }
        // A knob on the front is the one inside: it stands where the front's does.
        for (const port of kind.in) {
            const held = (projected.data as Record<string, unknown>)[port.name];
            if (held === undefined || !onFront(level, id, port)) continue;
            for (const lead of port.inside ?? []) {
                const [target, input] = splitRef(lead);
                const data = slice.nodes.get(`${innerPrefix}${target}`)?.data as Record<string, unknown> | undefined;
                if (data) data[input] = held;
            }
        }
        for (const [to, wire] of inner.connections) {
            slice.connections.set(`${innerPrefix}${to}`, { ...wire, id: `${innerPrefix}${to}`, sourceNodeId: `${innerPrefix}${wire.sourceNodeId}`, targetNodeId: `${innerPrefix}${wire.targetNodeId}` });
        }
        // The panels: left and right of what is inside, unless moved on this screen.
        const driven = drivenByNode(model);
        const at = [...inner.nodes].map(([id, n]) => ({ ...n.position, width: nodeSize(model, model.patch.nodes.get(id)!.kind, id, driven).width }));
        const left = at.length ? Math.min(...at.map((p) => p.x)) - 240 : 150;
        const right = at.length ? Math.max(...at.map((p) => p.x + p.width)) + 80 : 650;
        const top = at.length ? Math.min(...at.map((p) => p.y)) : 200;
        const panel = (name: string, type: 'input-panel' | 'output-panel', ports: PortDefinition[], x: number): GraphNode => ({
            id: `${innerPrefix}${name}`,
            type,
            category: 'routing',
            position: view.panels.get(`${innerPrefix}${name}`) ?? { x, y: top },
            data: { portLabels: Object.fromEntries(ports.map((p) => [p.id, p.name])) },
            ports,
            parentId: storeId,
            childIds: [],
            specialNodes: [],
        });
        slice.nodes.set(panels[0]!, panel(PANEL_IN, 'input-panel', panelPorts(kind.in.filter((port) => !isSwitch(kind, port.name)), 'output', EMPTY_IN), left));
        slice.nodes.set(panels[1]!, panel(PANEL_OUT, 'output-panel', panelPorts(kind.out, 'input', EMPTY_OUT), right));
        for (const port of kind.in) {
            for (const lead of port.inside ?? []) {
                const [target, input] = splitRef(lead);
                const id = leadConnectionId(innerPrefix, 'in', port.name, lead);
                const wire: Connection = { id, sourceNodeId: panels[0]!, sourcePortId: port.name, targetNodeId: `${innerPrefix}${target}`, targetPortId: input, type: connectionTypeOf(port) };
                slice.connections.set(id, wire);
            }
        }
        for (const port of kind.out) {
            const lead = port.inside?.[0];
            if (!lead) continue;
            const [source, output] = splitRef(lead);
            const socket = inner.nodes.get(source)?.ports.find((p) => p.direction === 'output' && corePortName(p.id) === output)?.id ?? output;
            const id = leadConnectionId(innerPrefix, 'out', port.name);
            slice.connections.set(id, { id, sourceNodeId: `${innerPrefix}${source}`, sourcePortId: socket, targetNodeId: panels[1]!, targetPortId: port.name, type: connectionTypeOf(port) });
        }
        dressHolders(model, slice, innerPrefix, view, depth + 1);
    }
}
