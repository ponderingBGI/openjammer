/**
 * The patch and what is inside its groups, as one text. A node inside a group
 * is `<group>/<id>`, as it is on the canvas; a group's own input is
 * `<group>/:inputs.<port>` seen from inside and `<group>.<port>` from outside,
 * and its outputs likewise. {@link planAll} takes an edit of such lines apart
 * into the levels they are about, plans each as `planEdit` plans the top, and
 * gives them back as one edit, taken whole or not at all.
 */

import type { CoreInside } from '../../core/CoreSession';
import { dropLeadLines, freeGroupKind, freePortName, isGroupKind, kindAfter, leadInLines, leadOutLines, PANEL_IN, PANEL_OUT, portLine, portUses, scopedLines, scopeOf, splitStoreId, type Scope } from '../../core/coreGroups';
import type { Position } from '../../engine/types';
import { groupInsideLines } from '../../core/groupMake';
import { patchAfter, withJoints } from '../../core/joins';
import { freeName, type CoreModel } from '../../core/projection';
import { quoteText, splitRef, type CoreDoc, type CoreNode, type Kind } from '../../core/protocol';
import { NAME_LINE, wordsOf, placesAfter, planEdit, printPatch, withoutRemark, type EditPlace, type PlannedEdit } from './patchText';

type Insides = ReadonlyMap<string, CoreInside>;
type Refused = { refused: string };

const TRACK_KIND = 'timeline.track';

/** Every group of the patch, however deep, by the ids of its nodes; the ones not read yet are left out. */
function groupsIn(root: CoreModel, insides: Insides, holder: string | null = null): Scope[] {
    const level = scopeOf(root, insides, holder);
    if (!level) return [];
    const inner = [...level.model.patch.nodes].filter(([, { kind }]) => isGroupKind(root.kinds.get(kind))).flatMap(([id]) => groupsIn(root, insides, `${level.prefix}${id}`));
    return holder === null ? inner : [level, ...inner];
}

/** The patch as `printPatch` gives it, then what is inside each group. */
export function printLevels(root: CoreModel, insides: Insides): string {
    const seen = new Map<string, string>();
    const inner = groupsIn(root, insides).map(({ kind, holder, prefix, model }) => {
        const twin = seen.get(kind!);
        // Two groups of one kind are one inside: what is changed in one is changed in both.
        if (twin) return `# inside ${holder} is the same as inside ${twin}, and changes with it`;
        seen.set(kind!, holder!);
        const { in: ins, out: outs } = root.kinds.get(kind!)!;
        const leads = [
            ...ins.flatMap((port) => (port.inside ?? []).map((lead) => `wire ${PANEL_IN}.${port.name} -> ${lead}`)),
            ...outs.flatMap((port) => (port.inside ?? []).map((lead) => `wire ${lead} -> ${PANEL_OUT}.${port.name}`)),
        ];
        return [`# inside ${holder}`, ...[printPatch(model), ...leads].join('\n').split('\n').filter(Boolean).map((line) => prefixed(line, prefix))].join('\n');
    });
    return [printPatch(root), ...inner].filter(Boolean).join('\n');
}

const prefixed = (line: string, prefix: string) => line.replace(/^node /, `node ${prefix}`).replace(/^wire (\S+) -> (\S+)$/, `wire ${prefix}$1 -> ${prefix}$2`);

/** The patch, the kinds and what is inside the groups, as the lines planned so far leave them. */
class Planned {
    readonly lines: string[] = [];
    readonly groups = new Map<string, { kind: Kind; patch: CoreDoc }>();
    root: CoreModel;
    readonly insides: Map<string, CoreInside>;

    constructor(root: CoreModel, insides: Insides) {
        this.root = { ...root, kinds: new Map(root.kinds) };
        this.insides = new Map(insides);
    }

    say(lines: readonly string[]) {
        this.lines.push(...lines);
        const top: string[] = [];
        for (const line of lines) {
            const [, id, inner] = /^inside (\S+) (.*)$/s.exec(line) ?? [];
            const [kind, inside] = [this.root.kinds.get(id ?? ''), this.insides.get(id ?? '')];
            if (!id) top.push(line);
            if (!kind || !inside) continue;
            const now = { kind: kindAfter(kind, inner!), patch: patchAfter(inside.patch, [inner!]) };
            (this.root.kinds as Map<string, Kind>).set(id!, now.kind);
            this.insides.set(id!, { ...inside, patch: now.patch });
            this.groups.set(id!, now);
        }
        if (top.length) this.root = { ...this.root, patch: patchAfter(this.root.patch, top) };
    }

    /** Takes in a kind made of a patch, and what is inside it. */
    hold(kind: Kind, inside: CoreInside) {
        (this.root.kinds as Map<string, Kind>).set(kind.id, kind);
        this.insides.set(kind.id, inside);
        this.groups.set(kind.id, { kind, patch: inside.patch });
    }
}

/** What a line is about: the ids it starts with, a port still on them. */
const idsOf = (line: string): string[] => /^(?:node|kind|del|name|set|unset) (\S+)/.exec(line)?.slice(1) ?? /^(?:un)?wire (\S+)(?: -> (\S+))?$/.exec(line)?.slice(1).filter(Boolean) ?? [];

/** The node at the top of the patch that an id, or a port of it, belongs to. */
const topOf = (id: string) => id.split(/[/.]/, 1)[0]!;

/** Which group a line is about (null: none, the top), and the line as it reads in there. */
function placed(line: string): { holder: string | null; line: string } | Refused {
    const ids = idsOf(line);
    const [holder = null, other = holder] = ids.map((id) => splitStoreId(id).holder);
    if (holder !== other) {
        const [from, to] = ids;
        const ways = [
            holder && `wire ${from} -> ${holder}/${PANEL_OUT}.<port>, and outside it is ${holder}.<port>`,
            other && `wire ${other}/${PANEL_IN}.<port> -> ${to}, and outside it is ${other}.<port>`,
        ].filter(Boolean);
        return { refused: `a wire does not go through the side of a group: ${line}\nGive the group a port: ${ways.join('; ')}` };
    }
    return { holder, line: holder === null ? line : ids.reduce((text, id) => text.replace(id, splitStoreId(id).local), line) };
}

/** Lines about the inside of groups, by the kind they change. */
type Levels = Map<string, { level: Scope; lines: string[] }>;

/** Sorts lines into those about the top and those about the inside of a group that `now` holds. */
function sorted(now: Planned, lines: readonly string[]): { top: string[]; levels: Levels } | Refused {
    const levels: Levels = new Map();
    const top: string[] = [];
    for (const line of lines) {
        const one = placed(line);
        if ('refused' in one) return one;
        if (one.holder === null) {
            top.push(one.line);
            continue;
        }
        const level = scopeOf(now.root, now.insides, one.holder);
        if (!level) return { refused: `there is no group ${one.holder} to go into` };
        const known = levels.get(level.kind!);
        if (known) known.lines.push(one.line);
        else levels.set(level.kind!, { level, lines: [one.line] });
    }
    return { top, levels };
}

/** Plans what is asked inside groups, and tells `plan` of it; what refuses it otherwise. */
function planLevels(now: Planned, levels: Levels, placeAt: (holder: string) => EditPlace, plan: PlannedEdit): Refused | null {
    // The deepest first: a port made in a group is there for the group around it.
    for (const { level, lines } of [...levels.values()].sort((a, b) => b.level.prefix.split('/').length - a.level.prefix.split('/').length)) {
        const made = planInside(now, level.holder!, lines, placeAt(level.holder!));
        if ('refused' in made) return { refused: `inside ${level.holder}: ${made.refused}` };
        plan.added.push(...made.added.map((id) => level.prefix + id));
        plan.touched.push(...made.touched.map((id) => level.prefix + id));
        plan.gaveWay.push(...made.gaveWay.map(({ from, to }) => ({ from: level.prefix + from, to: level.prefix + to })));
        for (const [asked, given] of made.renamed) plan.renamed.set(level.prefix + asked, level.prefix + given);
        if (made.room) Object.assign(plan, { room: made.room, roomIn: level.holder });
    }
    return null;
}

/** The lines for an edit of the patch and of what is inside its groups, or why it is none. */
export function planAll(root: CoreModel, insides: Insides, claimed: ReadonlySet<string>, text: string, placeAt: (holder: string | null) => EditPlace): PlannedEdit | Refused {
    let asked: string[] = [];
    const together: string[][] = [];
    const apart: string[] = [];
    const deeper: string[][] = [];
    for (const raw of text.split('\n')) {
        const line = withoutRemark(raw);
        if (!line) continue;
        const [op, id, ...rest] = line.split(/\s+/);
        if (op !== 'group' && op !== 'ungroup') {
            asked.push(line);
            continue;
        }
        if (!id || (op === 'group') !== rest.length > 0) return { refused: `group <id> <node> <node> ..., or ungroup <id>: ${line}` };
        if ([id, ...rest].some((one) => one.includes('/'))) {
            if (op === 'ungroup') return { refused: `a group inside a group is not taken apart: ${line}` };
            const { holder } = splitStoreId(id);
            if (rest.some((one) => splitStoreId(one).holder !== holder)) return { refused: `a group is made where its nodes are, as in: group voice/clean voice/hiss voice/cut. This is not: ${line}` };
            deeper.push([id, ...rest]);
        } else if (op === 'group') together.push([id, ...rest]);
        else apart.push(id);
    }
    if (!asked.length && !together.length && !apart.length && !deeper.length) return { refused: 'the edit holds no line' };
    const called = new Map(asked.flatMap((line) => {
        const [, id, name] = NAME_LINE.exec(line) ?? [];
        return id && deeper.some(([made]) => made === id) ? [[id, name!] as const] : [];
    }));
    asked = asked.filter((line) => !called.has(NAME_LINE.exec(line)?.[1] ?? ''));
    // The canvas is tidied as the groups leave it.
    const tidy = together.length > 0 && asked.includes('tidy');
    if (tidy) asked = asked.filter((line) => line !== 'tidy');
    // What is about a group the edit makes waits until it is made. One that takes the name of a
    // node put into it leaves that name to the node, but for what it is called.
    const groups = new Set(together.map(([id]) => id!));
    const fresh = new Set(together.flatMap(([id, ...members]) => (members.includes(id!) ? [] : [id!])));
    const waits = (line: string) => idsOf(line).some((id) => (NAME_LINE.test(line) && groups.has(id)) || fresh.has(topOf(id)));

    const now = new Planned(root, insides);
    const plan: PlannedEdit = { lines: now.lines, added: [], touched: [], gaveWay: [], renamed: new Map(), after: root.patch, groups: now.groups };
    const first = sorted(now, asked.filter((line) => !waits(line)));
    if ('refused' in first) return first;
    const refused = planLevels(now, first.levels, placeAt, plan)
        // What letting go of a port did at the top is done before what is asked there.
        ?? planTop(now, claimed, first.top, placeAt(null), together.length > 0, plan)
        ?? planGroups(now, claimed, together, apart, plan)
        ?? planFresh(now, asked.filter(waits), fresh, placeAt, plan)
        ?? planDeeper(now, deeper, called, claimed, plan);
    if (refused) return refused;
    for (const id of groups) {
        const said = asked.some((line) => NAME_LINE.exec(line)?.[1] === id) ? undefined : wordsOf(id);
        if (said) now.lines.push(`layout set ${plan.renamed.get(id) ?? id}.text ${quoteText(said)}`);
    }
    if (together.length) placeGroups(now, root, together, placeAt(null), tidy, plan);
    return { ...plan, after: now.root.patch };
}

/**
 * Gives the cards their places anew once nodes were put together: a group is
 * one card, where the room was made for all that is in it. One of nodes that
 * were there stands where they stood, one of new nodes finds its place as a
 * new node does.
 */
function placeGroups(now: Planned, before: CoreModel, together: string[][], place: EditPlace, tidy: boolean, plan: PlannedEdit): void {
    const { patch, layout } = now.root;
    const given = (id: string) => plan.renamed.get(id) ?? id;
    const groups = new Set(together.map(([id]) => given(id!)).filter((id) => patch.nodes.has(id)));
    const stood = new Map<string, Position>();
    for (const [id, ...members] of together) {
        const spots = members.map(given).flatMap((one) => (before.patch.nodes.has(one) ? (place.placeOf(one) ?? []) : stood.get(one) ?? []));
        const first = spots.sort((a, b) => a.x + a.y - b.x - b.y)[0];
        if (first) stood.set(given(id!), first);
    }
    const there = [...stood.keys()].filter((id) => patch.nodes.has(id)).map((id) => [id, patch.nodes.get(id)!] as const);
    const model = { ...before, kinds: now.root.kinds, patch: { ...before.patch, nodes: new Map([...before.patch.nodes, ...there]) } };
    const added = plan.added.filter((id) => patch.nodes.has(id) && !stood.has(id));
    const { spots, room } = placesAfter(model, patch, added, { ...place, placeOf: (id) => stood.get(id) ?? place.placeOf(id) }, tidy);
    for (const [id, { x, y }] of spots) {
        const sets = layout.nodes.get(id)?.sets;
        if (groups.has(id) || (sets && (Number(sets.get('x')) !== x || Number(sets.get('y')) !== y))) now.lines.push(`layout set ${id}.x ${x}`, `layout set ${id}.y ${y}`);
    }
    if (room) Object.assign(plan, { room, roomIn: undefined });
}

/** What an edit asks at the top of the patch, the groups it makes or takes apart left out. */
function planTop(now: Planned, claimed: ReadonlySet<string>, lines: readonly string[], place: EditPlace, keepPlaces: boolean, plan: PlannedEdit): Refused | null {
    if (!lines.length && !keepPlaces) return null;
    const made = planEdit(now.root, claimed, lines.join('\n'), place, keepPlaces);
    if ('refused' in made) return made;
    now.lines.push(...made.lines);
    const places = made.lines.flatMap((line) => (line.startsWith('layout ') ? [line.slice('layout '.length)] : []));
    now.root = { ...now.root, patch: made.after, layout: patchAfter(now.root.layout, places) };
    plan.added.push(...made.added);
    plan.touched.push(...made.touched);
    plan.gaveWay.push(...made.gaveWay);
    for (const [asked, given] of made.renamed) plan.renamed.set(asked, given);
    if (made.room) Object.assign(plan, { room: made.room, roomIn: undefined });
    return null;
}

/** Takes groups apart, and puts nodes together into new ones. */
function planGroups(now: Planned, claimed: ReadonlySet<string>, together: string[][], apart: string[], plan: PlannedEdit): Refused | null {
    if (!together.length && !apart.length) return null;
    const taken = new Set([...claimed, ...now.root.patch.nodes.keys()]);
    const after = { ...now.root.patch, nodes: new Map(now.root.patch.nodes), wires: new Map(now.root.patch.wires) };
    now.root = { ...now.root, patch: after };
    const gone = new Set<string>();
    for (const id of apart) {
        const kind = now.root.kinds.get(after.nodes.get(id)?.kind ?? '');
        if (!isGroupKind(kind)) return { refused: `${id} is no group` };
        now.lines.push(`ungroup ${id}`);
        plan.touched.push(...takeApart(after, now.root.layout, id, kind!, now.insides.get(kind!.id)?.patch));
        gone.add(id);
    }
    const stands: string[] = [];
    for (const [asked, ...members] of together) {
        const ids = members.map((id) => plan.renamed.get(id) ?? id);
        const lost = ids.find((id) => !after.nodes.has(id));
        if (lost) return { refused: `there is no node ${lost} to group` };
        // A track is played by the node of its name at the top of the patch: it stays there, wired to the group.
        const inside = ids.filter((id) => after.nodes.get(id)!.kind !== TRACK_KIND);
        if (!inside.length) return { refused: 'a track stays outside a group: name what it plays' };
        const id = freeName(now.root, asked!, taken);
        const kind = freeGroupKind(now.root.kinds);
        taken.add(id);
        if (id !== asked) plan.renamed.set(asked!, id);
        const all = withJoints(after, inside);
        now.lines.push(`group ${kind} ${id} ${all.join(' ')}`);
        putTogether(now, after, kind, id, all);
        for (const one of all) gone.add(one);
        stands.push(id);
    }
    const there = (id: string) => !gone.has(id);
    plan.added = [...plan.added.filter(there), ...stands];
    plan.touched = [...plan.touched.filter(there), ...stands];
    return null;
}

/** Puts nodes inside a group together into a group in there. Comes last: nothing else in the edit may be about what is in it. */
function planDeeper(now: Planned, deeper: string[][], called: ReadonlyMap<string, string>, claimed: ReadonlySet<string>, plan: PlannedEdit): Refused | null {
    const kinds = new Set<string>();
    const stands = new Set<string>();
    for (const [asked, ...members] of deeper) {
        const { holder, local } = splitStoreId(asked!);
        const level = scopeOf(now.root, now.insides, holder);
        if (!level?.kind) return { refused: `there is no group ${holder} to go into: make that in an edit before this one` };
        const ids = members.map((id) => splitStoreId(id).local);
        const lost = ids.find((id) => !level.model.patch.nodes.has(id));
        if (lost) return { refused: `there is no node ${holder}/${lost} to group` };
        const kind = freeGroupKind(now.root.kinds, kinds);
        const stand = freeName(now.root, 'group', new Set([...claimed, ...stands]));
        const id = freeName(level.model, local);
        const lines = groupInsideLines(level.model, now.root.kinds.get(level.kind)!, withJoints(level.model.patch, ids), kind, id, stand);
        if (!lines) return { refused: `what is in ${holder} is not known yet: try again` };
        kinds.add(kind);
        stands.add(stand);
        now.say(lines);
        now.say([`inside ${level.kind} layout set ${id}.text ${quoteText(called.get(asked!) ?? wordsOf(id) ?? id)}`]);
        if (id !== local) plan.renamed.set(asked!, level.prefix + id);
        plan.added.push(level.prefix + id);
        plan.touched.push(level.prefix + id);
    }
    return null;
}

/** What an edit asks of the groups it makes: their names, what is inside them, and the wires to their ports. */
function planFresh(now: Planned, lines: readonly string[], fresh: ReadonlySet<string>, placeAt: (holder: string | null) => EditPlace, plan: PlannedEdit): Refused | null {
    const given = (id: string) => plan.renamed.get(id) ?? id;
    /** An id by the names its parts got: the group, and a node that was put in it. */
    const named = (ref: string) => {
        const [, group, node, rest] = /^([^/.]+)(?:\/([^/.]+))?(.*)$/.exec(ref) ?? [];
        if (!group) return ref;
        const holder = given(group);
        if (!node) return holder + rest;
        const member = fresh.has(group) && now.insides.get(now.root.patch.nodes.get(holder)?.kind ?? '')?.patch.nodes.has(given(node));
        return `${holder}/${member ? given(node) : node}${rest}`;
    };
    const names: string[] = [];
    const others: string[] = [];
    for (const line of lines) {
        const [, id, name] = NAME_LINE.exec(line) ?? [];
        if (id && !id.includes('/')) names.push(`layout set ${given(id)}.text ${quoteText(name!)}`);
        else others.push(line.split(' ').map((word, i) => (i > 0 && idsOf(line).includes(word) ? named(word) : word)).join(' '));
    }
    now.lines.push(...names);
    const next = sorted(now, others);
    if ('refused' in next) return next;
    // A group just made is not on the canvas yet: what is in it lies where it lay.
    const inFresh = (holder: string): EditPlace => ({
        placeOf: (id) => {
            const sets = scopeOf(now.root, now.insides, holder)?.model.layout.nodes.get(id)?.sets;
            return sets?.has('x') ? { x: Number(sets.get('x')), y: Number(sets.get('y')) } : undefined;
        },
    });
    const refused = planLevels(now, next.levels, inFresh, plan);
    if (refused || !next.top.length) return refused;
    return planTop(now, new Set(), next.top, placeAt(null), false, plan);
}

/**
 * Puts nodes of `patch` into the group `id` of the kind `kindId`, as the
 * engine does (`group` in `core/oj-group`): what is wired across its side
 * becomes a port, named after the input or output it leads to.
 */
function putTogether(now: Planned, patch: { nodes: Map<string, CoreNode>; wires: Map<string, string> }, kindId: string, id: string, members: readonly string[]): void {
    const isIn = (ref: string) => members.includes(splitRef(ref)[0]);
    const inside = { nodes: new Map(members.map((one) => [one, patch.nodes.get(one)!])), wires: new Map([...patch.wires].filter(([to, from]) => isIn(to) && isIn(from))) };
    let kind: Kind = { id: kindId, dir: null, in: [], out: [], patch: true };
    const port = (side: 'in' | 'out', ref: string) => {
        const [node, name] = splitRef(ref);
        const spec = now.root.kinds.get(inside.nodes.get(node)!.kind)?.[side].find((one) => one.name === name);
        const free = freePortName(kind, side, name) === name ? name : freePortName(kind, side, `${node}_${name}`);
        if (spec) kind = kindAfter(kind, portLine(side, free, spec, [ref], inside.nodes.get(node)!.sets.get(name)));
        return `${id}.${free}`;
    };
    const wires = [...patch.wires];
    const crossing = (into: boolean) => wires.filter(([to, from]) => isIn(to) === into && isIn(from) !== into).sort();
    for (const [to, from] of wires) if (isIn(to) || isIn(from)) patch.wires.delete(to);
    // One cable into several inputs that are alike in all but their name is one input of the group.
    const ins = new Map<string, string>();
    for (const [to, from] of crossing(true)) {
        const [node, name] = splitRef(to);
        const spec = now.root.kinds.get(inside.nodes.get(node)!.kind)?.in.find((one) => one.name === name);
        const alike = spec && `${from} ${portLine('in', '', spec, [], inside.nodes.get(node)!.sets.get(name))}`;
        const same = kind.in.find((one) => one.name === ins.get(alike ?? ''));
        if (same) {
            kind = kindAfter(kind, portLine('in', same.name, same, [...same.inside!, to]));
            continue;
        }
        const made = port('in', to);
        patch.wires.set(made, from);
        if (alike) ins.set(alike, splitRef(made)[1]);
    }
    const outs = new Map<string, string>();
    for (const [to, from] of crossing(false).sort(([, a], [, b]) => (a < b ? -1 : Number(a > b)))) {
        if (!outs.has(from)) outs.set(from, port('out', from));
        patch.wires.set(to, outs.get(from)!);
    }
    for (const one of members) patch.nodes.delete(one);
    patch.nodes.set(id, { kind: kindId, sets: new Map() });
    const layout = { nodes: new Map([...now.root.layout.nodes].filter(([one]) => members.includes(one))), wires: new Map<string, string>() };
    now.hold(kind, { patch: inside, layout });
}

/**
 * Puts what is inside a group in its place in `patch`, as the engine does
 * (`ungroup` in `core/oj-group`), and gives the names it has there: its own,
 * or `<group>_<id>` where that one is taken.
 */
function takeApart(patch: { nodes: Map<string, CoreNode>; wires: Map<string, string> }, layout: CoreDoc, id: string, kind: Kind, inside: CoreDoc | undefined): string[] {
    const taken = new Set([...patch.nodes.keys(), ...layout.nodes.keys()].filter((one) => one !== id));
    const names = new Map<string, string>();
    for (const inner of inside?.nodes.keys() ?? []) {
        let name = inner;
        for (let n = 1; taken.has(name); n++) name = `${id}_${inner}${n > 1 ? n : ''}`;
        taken.add(name);
        names.set(inner, name);
    }
    const out = (ref: string) => {
        const [node, port] = splitRef(ref);
        return `${names.get(node) ?? node}.${port}`;
    };
    const wires = [...patch.wires];
    patch.nodes.delete(id);
    for (const [to, from] of wires) if (splitRef(to)[0] === id || splitRef(from)[0] === id) patch.wires.delete(to);
    for (const [inner, node] of inside?.nodes ?? []) patch.nodes.set(names.get(inner)!, node);
    for (const [to, from] of inside?.wires ?? []) patch.wires.set(out(to), out(from));
    /** Where a cable from `ref` comes from with the group gone. */
    const source = (ref: string) => {
        const [node, port] = splitRef(ref);
        if (node !== id) return ref;
        const lead = kind.out.find(({ name }) => name === port)?.inside?.[0];
        return lead && out(lead);
    };
    for (const [to, from] of wires) {
        const [node, port] = splitRef(to);
        const heard = node === id ? (kind.in.find(({ name }) => name === port)?.inside ?? []).map(out) : splitRef(from)[0] === id ? [to] : [];
        const by = source(from);
        if (by) for (const one of heard) patch.wires.set(one, by);
    }
    return [...names.values()];
}

/** What an edit does inside one group: to its nodes, and to the ports it has on the outside. */
function planInside(now: Planned, holder: string, lines: readonly string[], place: EditPlace): PlannedEdit | Refused {
    const level = () => scopeOf(now.root, now.insides, holder)!;
    const id = level().kind!;
    const kind = () => now.root.kinds.get(id)!;
    const [ports, own]: string[][] = [[], []];
    for (const line of lines) (/^(?:un)?wire (?:.* )?:(?:inputs|outputs)\./.test(line) ? ports : own).push(line);
    for (const line of own) {
        const ref = /^set (\S+)/.exec(line)?.[1];
        const port = ref && kind().in.find(({ inside }) => inside?.includes(ref));
        if (port) return { refused: `${ref} follows the group's own input: set ${holder}.${port.name}` };
    }
    const planned: PlannedEdit | Refused = own.length ? planEdit(level().model, new Set(), own.join('\n'), place) : { lines: [], added: [], touched: [], gaveWay: [], renamed: new Map(), after: level().model.patch };
    if ('refused' in planned) return planned;

    /** Lets go of the group's ports that lead to what `drop` tells. */
    const letGo = (drop: Parameters<typeof dropLeadLines>[3]) => now.say(dropLeadLines(now.root, now.insides, kind(), drop));
    // A port that led to a node that goes, or to an input that is wired inside now.
    const heard = new Set(own.flatMap((line) => /^wire \S+ -> (\S+)$/.exec(line)?.slice(1) ?? []));
    letGo((side, _port, lead) => !planned.after.nodes.has(splitRef(lead)[0]) || (side === 'in' && heard.has(lead)));
    now.say(scopedLines(id, planned.lines));

    const named = (ref: string) => {
        const [node, port] = splitRef(ref);
        return `${planned.renamed.get(node) ?? node}.${port}`;
    };
    const touched = new Set(planned.touched);
    for (const line of ports) {
        const [, op, from, to] = /^(wire|unwire) (\S+)(?: -> (\S+))?$/.exec(line) ?? [];
        const side = from?.startsWith(`${PANEL_IN}.`) ? 'in' : (to ?? from)?.startsWith(`${PANEL_OUT}.`) ? 'out' : null;
        const port = side && splitRef(side === 'in' ? from! : (to ?? from)!)[1];
        const node = side === 'in' ? to : to && from;
        if (!op || !side || !port || (op === 'wire' && !node)) return { refused: `a port of a group is made by wire ${PANEL_IN}.<port> -> <node.input> or wire <node.output> -> ${PANEL_OUT}.<port>, and let go by unwire: ${line}` };
        const lead = node && named(node);
        if (op === 'unwire') {
            letGo((at, name, one) => at === side && name === port && (!lead || lead === one));
            continue;
        }
        const fresh = kind()[side].some(({ name }) => name === port) ? undefined : port;
        // An input listens to one thing: it leaves the port it followed, and a new port of its own takes along what is wired in there.
        const old = side === 'in' && kind().in.find(({ name, inside }) => name !== port && inside?.includes(lead!));
        const taken = old && fresh !== undefined ? portUses(now.root, now.insides, id, 'in', old.name, port).after : [];
        if (old) letGo((at, name, one) => at === 'in' && name === old.name && one === lead);
        const make = side === 'in' ? leadInLines(level(), kind(), port, lead!, undefined, fresh) : leadOutLines(level(), kind(), port, lead!, fresh);
        if ('refused' in make) return make;
        now.say([...make, ...taken]);
        touched.add(splitRef(lead!)[0]);
    }
    return { ...planned, touched: [...touched] };
}
