/**
 * What a group is made with: the knobs on the front of its card, and a group
 * inside another one. The engine groups nodes of the patch itself
 * (`group <kind> <node> <members...>`); inside a kind there is no such word, so
 * there it is put together from the ones there are: an empty group, filled,
 * and put in the place of its members. Pure functions only.
 */

import { freePortName, portLine } from './coreGroups';
import { faceInputs } from './faceInputs';
import { hasPlace, isNumberInput, type CoreModel } from './projection';
import { splitRef, type Kind, type KindPort } from './protocol';

/** What a hand goes to first on an effect or an instrument, the first of these it has. */
const FIRST = ['mix', 'amount', 'drive', 'gain', 'cutoff', 'threshold', 'width', 'depth', 'level'];
/** More knobs than this are a panel to read, not a front. */
const MOST_FRONT = 6;

/** The one knob that stands for a node on the card of its group, or none. */
export function firstKnob(kind: Kind): KindPort | undefined {
    const drawn = faceInputs(kind);
    return FIRST.flatMap((name) => kind.in.find((port) => port.name === name && isNumberInput(port) && drawn.has(name)) ?? [])[0];
}

const placeOf = ({ layout }: CoreModel, id: string) => {
    const sets = layout.nodes.get(id)?.sets;
    return { x: Number(sets?.get('x') ?? 0), y: Number(sets?.get('y') ?? 0) };
};

/**
 * Lines that put a knob for each node of a new group `kind` on its card, named
 * after the node and left to right as they stand. A knob that a cable turns has
 * its input there already.
 */
export function frontLines(model: CoreModel, kind: string, members: readonly string[]): string[] {
    const ports = new Set(members.flatMap((id) => {
        const spec = model.kinds.get(model.patch.nodes.get(id)?.kind ?? '');
        return [...spec?.in ?? [], ...spec?.out ?? []].map((port) => port.name);
    }));
    const stands = [...members].sort((a, b) => placeOf(model, a).x - placeOf(model, b).x || placeOf(model, a).y - placeOf(model, b).y);
    return stands.flatMap((id) => {
        const node = model.patch.nodes.get(id);
        const spec = model.kinds.get(node?.kind ?? '');
        const knob = spec && firstKnob(spec);
        // A port of that name may come of a cable.
        if (!node || !knob || ports.has(id) || model.patch.wires.has(`${id}.${knob.name}`)) return [];
        return [`inside ${kind} ${portLine('in', id, knob, [`${id}.${knob.name}`], node.sets.get(knob.name))}`];
    }).slice(0, MOST_FRONT);
}

const alike = (a: KindPort, b: KindPort) => a.flow === b.flow && a.type === b.type && a.min === b.min && a.max === b.max && a.unit === b.unit;

/**
 * Group nodes inside the kind `outer`, whose inside `model` is: the new kind
 * `kind`, and its node `id` in there. `stand` is a free name in the patch, for
 * the node that brings the empty kind and goes again. Null when a node or a
 * kind of it is not known.
 */
export function groupInsideLines(model: CoreModel, outer: Kind, members: readonly string[], kind: string, id: string, stand: string): string[] | null {
    const within = new Set(members);
    const portOf = (ref: string, side: 'in' | 'out') => {
        const [node, name] = splitRef(ref);
        return model.kinds.get(model.patch.nodes.get(node)?.kind ?? '')?.[side].find((port) => port.name === name);
    };
    const fresh: Kind = { ...outer, id: kind, in: [], out: [] };
    const into = (line: string) => `inside ${kind} ${line}`;
    const around = (line: string) => `inside ${outer.id} ${line}`;

    const filled: string[] = [];
    for (const member of members) {
        const node = model.patch.nodes.get(member);
        if (!node) return null;
        filled.push(into([`node ${member} ${node.kind}`, ...[...node.sets].map(([port, value]) => `${port}=${value}`)].join(' ')));
        if (hasPlace(model, member)) filled.push(into(['layout node', member, 'place', ...[...model.layout.nodes.get(member)!.sets].map(([key, value]) => `${key}=${value}`)].join(' ')));
    }

    /** The inputs of the new kind: what feeds each, what it is like, and where it leads. */
    const ins: Array<{ from: string; like: KindPort; written?: string; leads: string[] }> = [];
    const outs = new Map<string, { like: KindPort; to: string[] }>();
    for (const [to, from] of model.patch.wires) {
        const [here, there] = [within.has(splitRef(to)[0]), within.has(splitRef(from)[0])];
        if (here && there) filled.push(into(`wire ${from} -> ${to}`));
        else if (here) {
            const like = portOf(to, 'in');
            if (!like) return null;
            const known = ins.find((one) => one.from === from && alike(one.like, like));
            if (known) known.leads.push(to);
            else ins.push({ from, like, written: model.patch.nodes.get(splitRef(to)[0])?.sets.get(splitRef(to)[1]), leads: [to] });
        } else if (there) {
            const like = portOf(from, 'out');
            if (!like) return null;
            const known = outs.get(from);
            if (known) known.to.push(to);
            else outs.set(from, { like, to: [to] });
        }
    }

    const swap: string[] = [];
    const named = (side: 'in' | 'out', like: KindPort, ref: string) => {
        const name = freePortName(fresh, side, fresh[side].some((port) => port.name === like.name) ? ref.replace('.', '_') : like.name);
        fresh[side].push({ ...like, name });
        return name;
    };
    for (const { from, like, written, leads } of ins) {
        const name = named('in', like, leads[0]!);
        filled.push(into(portLine('in', name, like, leads, written)));
        swap.push(around(`wire ${from} -> ${id}.${name}`));
    }
    for (const [from, { like, to }] of outs) {
        const name = named('out', like, from);
        filled.push(into(portLine('out', name, like, [from])));
        for (const end of to) swap.push(around(`unwire ${end}`), around(`wire ${id}.${name} -> ${end}`));
    }
    // What the group around it leads to in here is led to through the new one.
    for (const port of outer.in) {
        const leads = (port.inside ?? []).filter((lead) => within.has(splitRef(lead)[0]));
        if (!leads.length) continue;
        const name = named('in', port, leads[0]!);
        filled.push(into(portLine('in', name, port, leads)));
        swap.push(around(portLine('in', port.name, port, [...(port.inside ?? []).filter((lead) => !leads.includes(lead)), `${id}.${name}`])));
    }
    for (const port of outer.out) {
        const from = port.inside?.[0];
        if (!from || !within.has(splitRef(from)[0])) continue;
        const known = [...outs.keys()].indexOf(from);
        const name = known < 0 ? named('out', port, from) : fresh.out[known]!.name;
        if (known < 0) filled.push(into(portLine('out', name, port, [from])));
        swap.push(around(portLine('out', port.name, port, [`${id}.${name}`])));
    }

    const at = members.map((member) => placeOf(model, member)).sort((a, b) => a.x + a.y - b.x - b.y)[0] ?? { x: 0, y: 0 };
    return [
        `group ${kind} ${stand}`,
        ...filled,
        ...frontLines(model, kind, members).filter((line) => !outer.in.some((port) => port.inside?.includes(line.slice(line.lastIndexOf(' ') + 1)))),
        around(`node ${id} ${kind}`),
        around(`layout node ${id} place x=${at.x} y=${at.y}`),
        ...swap,
        ...members.flatMap((member) => [around(`del ${member}`), ...(hasPlace(model, member) ? [around(`layout del ${member}`)] : [])]),
        `del ${stand}`,
    ];
}
