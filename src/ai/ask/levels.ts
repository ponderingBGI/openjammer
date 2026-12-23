/**
 * The patch and what is inside its groups, as one text. A node inside a group
 * is `<group>/<id>`, as it is on the canvas; a group's own input is
 * `<group>/:inputs.<port>` seen from inside and `<group>.<port>` from outside,
 * and its outputs likewise. {@link planAll} takes an edit of such lines apart
 * into the levels they are about, plans each as `planEdit` plans the top, and
 * gives them back as one edit, taken whole or not at all.
 */

import type { CoreInside } from '../../core/CoreSession';
import { dropLeadLines, freeGroupKind, isGroupKind, kindAfter, leadInLines, leadOutLines, PANEL_IN, PANEL_OUT, scopedLines, scopeOf, splitStoreId, type Scope } from '../../core/coreGroups';
import { patchAfter, withJoints } from '../../core/joins';
import { freeName, type CoreModel } from '../../core/projection';
import { quoteText, splitRef, type CoreDoc, type CoreNode, type Kind } from '../../core/protocol';
import { NAME_LINE, planEdit, printPatch, type EditPlace, type PlannedEdit } from './patchText';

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
}

/** Which group a line is about (null: none, the top), and the line as it reads in there. */
function placed(line: string): { holder: string | null; line: string } | Refused {
    const ids = /^(?:node|kind|del|name|set|unset) (\S+)/.exec(line)?.slice(1) ?? /^(?:un)?wire (\S+)(?: -> (\S+))?$/.exec(line)?.slice(1).filter(Boolean) ?? [];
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

/** The lines for an edit of the patch and of what is inside its groups, or why it is none. */
export function planAll(root: CoreModel, insides: Insides, claimed: ReadonlySet<string>, text: string, placeAt: (holder: string | null) => EditPlace): PlannedEdit | Refused {
    const levels = new Map<string, { level: Scope; lines: string[] }>();
    const top: string[] = [];
    const together: string[][] = [];
    const apart: string[] = [];
    for (const raw of text.split('\n')) {
        const line = raw.trim();
        if (!line) continue;
        const [op, id, ...rest] = line.split(/\s+/);
        if (op === 'group' || op === 'ungroup') {
            if (!id || (op === 'group') !== rest.length > 0) return { refused: `group <id> <node> <node> ..., or ungroup <id>: ${line}` };
            if ([id, ...rest].some((one) => one.includes('/'))) return { refused: `groups are made and taken apart at the top of the patch only: ${line}` };
            if (op === 'group') together.push([id, ...rest]);
            else apart.push(id);
            continue;
        }
        const one = placed(line);
        if ('refused' in one) return one;
        if (one.holder === null) {
            top.push(one.line);
            continue;
        }
        const level = scopeOf(root, insides, one.holder);
        if (!level) return { refused: `there is no group ${one.holder} to go into${together.some(([made]) => made === one.holder) ? ' yet: send what is about its inside as an edit of its own, after the one that makes it' : ''}` };
        const known = levels.get(level.kind!);
        if (known) known.lines.push(one.line);
        else levels.set(level.kind!, { level, lines: [one.line] });
    }

    const now = new Planned(root, insides);
    const plan: PlannedEdit = { lines: now.lines, added: [], touched: [], renamed: new Map(), after: root.patch, groups: now.groups };
    // The deepest first: a port made in a group is there for the group around it.
    for (const { level, lines } of [...levels.values()].sort((a, b) => b.level.prefix.split('/').length - a.level.prefix.split('/').length)) {
        const made = planInside(now, level.holder!, lines, placeAt(level.holder));
        if ('refused' in made) return { refused: `inside ${level.holder}: ${made.refused}` };
        plan.added.push(...made.added.map((id) => level.prefix + id));
        plan.touched.push(...made.touched.map((id) => level.prefix + id));
        for (const [asked, given] of made.renamed) plan.renamed.set(level.prefix + asked, level.prefix + given);
        if (made.room) plan.room = made.room;
    }
    if (!top.length && !together.length && !apart.length) return levels.size ? { ...plan, after: now.root.patch } : { refused: 'the edit holds no line' };
    // What letting go of a port did at the top is done before what is asked there.
    return planTop(now, claimed, top, together, apart, plan, placeAt(null));
}

function planTop({ root: model, insides }: Planned, claimed: ReadonlySet<string>, top: string[], together: string[][], apart: string[], plan: PlannedEdit, place: EditPlace): PlannedEdit | Refused {
    const groups = new Set(together.map(([id]) => id));
    // A group's name is given once it is there.
    const names = top.flatMap((line) => {
        const [, id, name] = NAME_LINE.exec(line) ?? [];
        return id && groups.has(id) ? [[id, name!] as const] : [];
    });
    const lines = top.filter((line) => !groups.has(NAME_LINE.exec(line)?.[1] ?? ''));
    let made: PlannedEdit = { lines: [], added: [], touched: [], renamed: new Map(), after: model.patch };
    if (lines.length) {
        const planned = planEdit(model, claimed, lines.join('\n'), place, together.length > 0);
        if ('refused' in planned) return planned;
        made = planned;
    } else if (together.length) made.lines.push(...placesOf(model, place));

    const more: string[] = [];
    const taken = new Set([...claimed, ...made.after.nodes.keys()]);
    const after = { ...made.after, nodes: new Map(made.after.nodes), wires: new Map(made.after.wires) };
    const kinds = new Map(model.kinds);
    const renamed = new Map([...plan.renamed, ...made.renamed]);
    const gone = new Set<string>();
    const back: string[] = [];
    for (const id of apart) {
        const kind = model.kinds.get(after.nodes.get(id)?.kind ?? '');
        if (!isGroupKind(kind)) return { refused: `${id} is no group` };
        more.push(`ungroup ${id}`);
        back.push(...takeApart(after, model.layout, id, kind!, insides.get(kind!.id)?.patch));
        gone.add(id);
    }
    const stands: string[] = [];
    for (const [asked, ...members] of together) {
        const ids = members.map((id) => made.renamed.get(id) ?? id);
        const lost = ids.find((id) => !after.nodes.has(id));
        if (lost) return { refused: `there is no node ${lost} to group` };
        // A track is played by the node of its name at the top of the patch: it stays there, wired to the group.
        const inside = ids.filter((id) => after.nodes.get(id)!.kind !== TRACK_KIND);
        if (!inside.length) return { refused: 'a track stays outside a group: name what it plays' };
        const id = freeName({ ...model, patch: after }, asked!, taken);
        const kind = freeGroupKind(kinds);
        kinds.set(kind, { id: kind, in: [], out: [] } as unknown as Kind);
        taken.add(id);
        if (id !== asked) renamed.set(asked!, id);
        const all = withJoints(after, inside);
        more.push(`group ${kind} ${id} ${all.join(' ')}`);
        for (const one of all) {
            after.nodes.delete(one);
            gone.add(one);
        }
        after.nodes.set(id, { kind, sets: new Map() });
        stands.push(id);
    }
    for (const [id, name] of names) more.push(`layout set ${renamed.get(id) ?? id}.text ${quoteText(name)}`);
    const there = (id: string) => !gone.has(id);
    return {
        lines: [...plan.lines, ...made.lines, ...more],
        added: [...plan.added, ...made.added.filter(there), ...stands],
        touched: [...plan.touched, ...[...made.touched, ...back].filter(there), ...stands],
        room: made.room ?? plan.room,
        renamed,
        after,
        groups: plan.groups,
    };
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

/** Where every node is seen now, written down: a group's places come from its members'. */
function placesOf(model: CoreModel, place: EditPlace): string[] {
    const planned = planEdit(model, new Set(), '', place, true);
    return 'refused' in planned ? [] : planned.lines;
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
    const planned: PlannedEdit | Refused = own.length ? planEdit(level().model, new Set(), own.join('\n'), place) : { lines: [], added: [], touched: [], renamed: new Map(), after: level().model.patch };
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
        const make = side === 'in' ? leadInLines(level(), kind(), port, lead!, undefined, fresh) : leadOutLines(level(), kind(), port, lead!, fresh);
        if ('refused' in make) return make;
        now.say(make);
        touched.add(splitRef(lead!)[0]);
    }
    return { ...planned, touched: [...touched] };
}
