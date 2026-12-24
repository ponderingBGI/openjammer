/**
 * What stands on a cable, or where cables meet, so that any can go anywhere.
 *
 * Two cables in one socket: an input of the core has one wire, so where two
 * sounds (or the notes of two keyboards) go into one input, a node adds them
 * up on the way: an `audio.mix` or a `note.mix`. So do the wheels and
 * the pedals of two devices that play one instrument, in a `ctl.add`; in any
 * other place that one is a card. A cable between two sorts of
 * signal: a sound put into a number moves it by how loud it is, from where it
 * was set up to its most (`audio.level`), notes put into a colour give it one
 * for each chord (`note.colour`), and notes put into a number set it by the
 * key: how high it is, or which white key where the number chooses
 * (`note.number`). A button is pressed by notes, one for each that begins
 * (`note.trigger`), and by a number that rises past a half, such as a pedal
 * (`ctl.trigger`). What moves by itself, a slow wave or how loud a sound is,
 * moves a dial around where the hand has it (`ctl.sway`), or around where the
 * cable has it that turns the dial: a knob of a device, a fader. And a cable
 * that takes only a part of a sound along, into an effect several tracks share,
 * has what says how much on it (`audio.send`, see `sends.ts`).
 *
 * That node is no card: the canvas and the assistant's text show the cables
 * themselves, and pulling one out leaves the rest as it was, with no node
 * between. Every node of these kinds that has its signals wired and leads to
 * one place is such a joint, whoever made it.
 */

import { swayed } from './sway';
import { parseOp, splitRef, type CoreDoc, type CoreOp, type Kind, type KindPort } from './protocol';

/** What adds two of a kind of signal up: by the flow and type of the input they go into. */
const JOINTS: Readonly<Record<string, { kind: string; out: string }>> = {
    'stream audio': { kind: 'audio.mix', out: 'audio' },
    'event note': { kind: 'note.mix', out: 'notes' },
};
/** What adds up two wheels, or two pedals. */
const HANDS = { kind: 'ctl.add', out: 'value' };
/** Where they go. */
const PLAYED = ['bend', 'pedal', 'sustain', 'wheel'];
/** Whether an input is where a wheel or a pedal goes: 0 while no hand is on it. A `sustain` that rests above 0 is the level of an envelope. */
export const isHands = ({ name, flow, type, default: rest }: KindPort): boolean =>
    flow === 'value' && type === 'number' && !rest && PLAYED.includes(name);
/** Whether a number chooses among a few (a picture, a shape, a sound), and is not one of how much. */
export function chooses({ unit, min, max, default: set }: KindPort): boolean {
    if (unit !== undefined || min === undefined || max === undefined || ![min, max, set].every(Number.isInteger)) return false;
    return max - min >= 3 && max - min <= 16;
}
/** What turns one sort of signal into another: by the flow and type it comes from and goes into. */
const TURNS: Readonly<Record<string, { kind: string; into: string; out: string; sets(port: KindPort, held: string | undefined): string }>> = {
    'stream audio > value number': {
        kind: 'audio.level',
        into: 'audio',
        out: 'level',
        sets: (port, held) => {
            const [set, most] = [Number(held ?? port.default ?? port.min ?? 0), port.max ?? 1];
            // One that is at its most already is moved from its least.
            return ` low=${set < most ? set : port.min ?? 0} high=${most}`;
        },
    },
    'event note > value colour': {
        kind: 'note.colour',
        into: 'notes',
        out: 'colour',
        sets: (port, held) => {
            const first = held ?? (Array.isArray(port.default) ? port.default.join(',') : undefined);
            return first ? ` first=${first}` : '';
        },
    },
    'event note > value number': {
        kind: 'note.number',
        into: 'notes',
        out: 'value',
        sets: (port, held) => {
            const [low, high] = [port.min ?? 0, port.max ?? 1];
            return ` low=${low} high=${high} first=${held ?? port.default ?? low}${chooses(port) ? ' whole=1' : ''}`;
        },
    },
    'event note > event trigger': { kind: 'note.trigger', into: 'notes', out: 'press', sets: () => '' },
    'value number > event trigger': { kind: 'ctl.trigger', into: 'value', out: 'press', sets: () => '' },
};
/** What lets a part of a sound through. */
export const SEND_KIND = 'audio.send';
/** What puts movement on a dial. */
export const SWAY_KIND = 'ctl.sway';
/** How much of a dial's way the movement takes until a hand says otherwise: a wave swings a little, and a sound, seldom at its loudest, pushes further. */
const [SWING, PUSH] = [0.3, 0.5];
/** The outputs that move by themselves from 0 to 1, each with what it is at rest: a wave swings to both sides of the dial, an envelope pushes it. */
const MOVES: ReadonlyMap<string, number> = new Map([['ctl.lfo.value', 0.5], ['ctl.cycle.value', 0.5], ['audio.envelope.level', 0]]);

/** Whether an input is an amount between two ends, which can be moved around where it is. */
const isDial = (port: KindPort | undefined): port is KindPort & { min: number; max: number } =>
    port?.flow === 'value' && port.type === 'number' && port.min !== undefined && port.max !== undefined && !port.choices && !chooses(port);

/** The movement a dial that holds `held` gets from what is `rest` when still. What pushes goes to the side that has the room. */
function swayLine(port: KindPort & { min: number; max: number }, held: string | undefined, rest: number, loud: boolean): string {
    const own = Number(held ?? port.default ?? port.min);
    const depth = loud ? PUSH : SWING;
    const room = rest > 0 || swayed(port, own, depth) < port.max || own <= port.min;
    return `${SWAY_KIND} rest=${rest} depth=${room ? depth : -depth}`;
}

/** What `from` is at rest where it moves by itself, else nothing. A wave told where to go, by a number or a cable, says so in the dial's own numbers. */
function restOf(patch: CoreDoc, from: string): number | undefined {
    const [id, output] = splitRef(from);
    const node = patch.nodes.get(id);
    return node && !['low', 'high'].some((end) => node.sets.has(end) || patch.wires.has(`${id}.${end}`)) ? MOVES.get(`${node.kind}.${output}`) : undefined;
}

/** Whether an output of one sort is turned into what an input of another needs. */
export const turns = (from: KindPort, to: KindPort): boolean => `${from.flow} ${from.type} > ${to.flow} ${to.type}` in TURNS;
/** The inputs of each kind of joint that cables go into. */
const ENDS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
    ...Object.values(JOINTS).map(({ kind }) => [kind, ['a', 'b']] as const),
    ...Object.values(TURNS).map(({ kind, into }) => [kind, [into]] as const),
    [SWAY_KIND, ['by']],
    [SEND_KIND, ['audio']],
    [HANDS.kind, ['a', 'b']],
]);
/** The kinds that are nothing but joints. */
export const JOINT_KINDS: ReadonlySet<string> = new Set([...ENDS.keys()].filter((kind) => kind !== HANDS.kind));
/** The input of a movement for what turns the dial it is on, which need not be there: a hand does without. */
const HOLD = 'at';

/** The inputs of a node `id` that all have cables where it is a joint. */
const endsOf = (patch: CoreDoc, id: string): string[] => (ENDS.get(patch.nodes.get(id)?.kind ?? '') ?? []).map((end) => `${id}.${end}`);
const isSway = (patch: CoreDoc, id: string): boolean => patch.nodes.get(id)?.kind === SWAY_KIND;
/** All the inputs of the joint `id` that cables go into. */
const allEndsOf = (patch: CoreDoc, id: string): string[] => [...endsOf(patch, id), ...(isSway(patch, id) ? [`${id}.${HOLD}`] : [])];

/** The one dial that the movement `id` is on. */
function dialMovedBy(patch: CoreDoc, id: string): string | undefined {
    if (!isSway(patch, id)) return undefined;
    const dials = [...patch.wires].filter(([, from]) => splitRef(from)[0] === id);
    return dials.length === 1 ? dials[0]![0] : undefined;
}

/** Where a cable goes that turns the dial `to`: into the dial, or into what moves it. */
export function holdOf(patch: CoreDoc, to: string): string {
    const from = patch.wires.get(to);
    const id = from && splitRef(from)[0];
    return id && dialMovedBy(patch, id) ? `${id}.${HOLD}` : to;
}

/** The dial that a cable into `to` turns: {@link holdOf} the other way round. */
export function dialOf(patch: CoreDoc, to: string): string {
    const [id, port] = splitRef(to);
    return (port === HOLD && dialMovedBy(patch, id)) || to;
}

/** The joints of a patch, each with the input it leads to. */
export function jointsOf(patch: CoreDoc): Map<string, string> {
    const leads = new Map<string, string>();
    const more = new Set<string>();
    for (const [to, from] of patch.wires) {
        const [id] = splitRef(from);
        if (!ENDS.has(patch.nodes.get(id)?.kind ?? '')) continue;
        if (leads.has(id)) more.add(id);
        leads.set(id, to);
    }
    for (const id of leads.keys()) if (more.has(id) || !endsOf(patch, id).every((end) => patch.wires.has(end))) leads.delete(id);
    // All that leads on to one that is a card is no joint either, so where each ends is looked at first.
    const adds = [...leads.keys()].filter((id) => patch.nodes.get(id)!.kind === HANDS.kind);
    const cards = adds.filter((id) => !PLAYED.includes(splitRef(socketOf(patch, leads.get(id)!, leads))[1]));
    for (const id of cards) leads.delete(id);
    return leads;
}

/** The inputs that hear the output `from`, but for those that take only a part of it along: where all of it goes. */
export const hears = (patch: CoreDoc, from: string): string[] =>
    [...patch.wires].flatMap(([to, by]) => (by === from && patch.nodes.get(splitRef(to)[0])?.kind !== SEND_KIND ? [to] : []));

/** The input a sound gets to, past what adds it to others or lets a part of it through. */
export function socketOf(patch: CoreDoc, to: string, joints: ReadonlyMap<string, string> = jointsOf(patch)): string {
    let socket = to;
    for (const seen = new Set<string>(); ;) {
        const [node] = splitRef(socket);
        const next = joints.get(node);
        if (next === undefined || seen.has(node)) return socket;
        seen.add(node);
        socket = next;
    }
}

/** The port `ref` names, on one side of its kind. */
function portOf(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, ref: string, side: 'in' | 'out'): KindPort | undefined {
    const [node, name] = splitRef(ref);
    return kinds.get(patch.nodes.get(node)?.kind ?? '')?.[side].find((one) => one.name === name);
}

/** Whether cables add up in the input `to`, and what adds them. */
function jointFor(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, to: string) {
    const port = portOf(patch, kinds, to, 'in');
    const joint = port && (isHands(port) ? HANDS : JOINTS[`${port.flow} ${port.type}`]);
    return joint && kinds.has(joint.kind) ? { ...joint, flow: port.flow } : undefined;
}

/** The wires that go into the input `to`, through any joints: each the input it ends in, and the output it comes from. */
export function wiresInto(patch: CoreDoc, to: string, joints: ReadonlyMap<string, string> = jointsOf(patch)): Array<{ to: string; from: string }> {
    const wires: Array<{ to: string; from: string }> = [];
    // An edit not asked for yet may go round in a circle, which the engine refuses.
    const seen = new Set<string>();
    const into = (input: string): void => {
        const from = patch.wires.get(input);
        if (!from) return;
        const [id] = splitRef(from);
        if (!joints.has(id)) wires.push({ to: input, from });
        else if (!seen.has(id)) {
            seen.add(id);
            allEndsOf(patch, id).forEach(into);
        }
    };
    into(to);
    return wires;
}

/** The two cards the wire into `to` is a cable between, past any joints: of several it carries the sound of, the first. */
export function cardsOn(patch: CoreDoc, to: string): [from: string, to: string] | null {
    const joints = jointsOf(patch);
    const source = wiresInto(patch, to, joints)[0];
    if (!source) return null;
    let [hears] = splitRef(to);
    for (const seen = new Set<string>(); joints.has(hears) && !seen.has(hears); [hears] = splitRef(joints.get(hears)!)) seen.add(hears);
    return [splitRef(source.from)[0], hears];
}

/** An input that only listens: what goes in there turns the sound down, and is not in it. */
const listensIn = (port: KindPort): boolean => port.flow === 'stream' && port.name === 'by';

/** The nodes whose signal reaches the output `from`, along wires of the flow it has. */
function feeding(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, from: string, flow: string): Set<string> {
    const found = new Set<string>();
    const left = [splitRef(from)[0]];
    for (let id = left.pop(); id !== undefined; id = left.pop()) {
        for (const port of kinds.get(patch.nodes.get(id)?.kind ?? '')?.in ?? []) {
            const wire = port.flow === flow && !listensIn(port) ? patch.wires.get(`${id}.${port.name}`) : undefined;
            const source = wire && splitRef(wire)[0];
            if (!source || found.has(source)) continue;
            found.add(source);
            left.push(source);
        }
    }
    return found;
}

/**
 * The lines that wire `from` into `to` beside what goes in there already, or
 * in its place where the input takes one alone (a value, a picture). What moves
 * a dial and what turns it are beside each other too. A sound
 * that `from` is made of gives its place too, unless `keeps` says otherwise:
 * the effect put between a drum and the speaker, not both. `name` gives a
 * new node its id. What goes in between is whole before the cable moves over
 * to it, so a sound that is held goes on.
 */
export function wireLines(
    patch: CoreDoc,
    kinds: ReadonlyMap<string, Kind>,
    from: string,
    to: string,
    name: (base: string) => string,
    keeps: (from: string) => boolean = () => false,
): string[] {
    const there = wiresInto(patch, to);
    if (there.some((wire) => wire.from === from)) return [];
    const [source, target] = [portOf(patch, kinds, from, 'out'), portOf(patch, kinds, to, 'in')];
    const hold = holdOf(patch, to);
    // What stretches a wave onto a range takes it as it is, and so does what puts it on a dial.
    if (isDial(target) && kinds.has(SWAY_KIND) && !['ctl.scale', SWAY_KIND].includes(patch.nodes.get(splitRef(to)[0])!.kind)) {
        const loud = source?.flow === 'stream' && source.type === 'audio' && kinds.has('audio.level');
        const rest = loud ? 0 : restOf(patch, from);
        if (rest !== undefined) {
            const id = name(`${splitRef(from)[0]}-sway`);
            const level = loud ? name(`${splitRef(from)[0]}-level`) : null;
            // What turns the dial goes on doing so. Another movement gives its place, and so does what `from` moved it through.
            const holds = patch.wires.get(hold);
            const held = holds && restOf(patch, holds) === undefined && !feeding(patch, kinds, holds, 'value').has(splitRef(from)[0]) ? holds : undefined;
            const lines = [
                ...(level ? [`node ${level} audio.level`, `wire ${from} -> ${level}.audio`] : []),
                `node ${id} ${swayLine(target, held ? undefined : patch.nodes.get(splitRef(to)[0])?.sets.get(splitRef(to)[1]), rest, loud)}`,
                `wire ${level ? `${level}.level` : from} -> ${id}.by`,
                ...(held ? [`wire ${held} -> ${id}.${HOLD}`] : []),
                ...(there.length ? [`unwire ${to}`] : []),
                `wire ${id}.move -> ${to}`,
            ];
            return [...lines, ...tidyLines(patch, lines)];
        }
    }
    const turn = source && target && TURNS[`${source.flow} ${source.type} > ${target.flow} ${target.type}`];
    if (turn && kinds.has(turn.kind)) {
        const [node, port] = splitRef(to);
        const id = name(`${splitRef(from)[0]}-${turn.out}`);
        return [`node ${id} ${turn.kind}${turn.sets(target, patch.nodes.get(node)?.sets.get(port))}`, `wire ${from} -> ${id}.${turn.into}`, ...(patch.wires.has(hold) ? [`unwire ${hold}`] : []), `wire ${id}.${turn.out} -> ${hold}`];
    }
    if (hold !== to) return [...(patch.wires.has(hold) ? [`unwire ${hold}`] : []), `wire ${from} -> ${hold}`];
    if (!there.length) return [`wire ${from} -> ${to}`];
    const joint = jointFor(patch, kinds, to);
    if (!joint) return [`unwire ${to}`, `wire ${from} -> ${to}`];
    const parts = feeding(patch, kinds, from, joint.flow);
    const [place, ...more] = there.filter((wire) => parts.has(splitRef(wire.from)[0]) && !keeps(wire.from));
    if (place) {
        // Right where the first of them went in, so what is added to it is not touched.
        const lines = [`unwire ${place.to}`, `wire ${from} -> ${place.to}`, ...more.map((wire) => `unwire ${wire.to}`)];
        return [...lines, ...tidyLines(patch, lines, [], splitRef(to)[0])];
    }
    const alone = ownMixLines(patch, to, name);
    const was = patchAfter(patch, alone).wires.get(to)!;
    const id = name('mix');
    return [...alone, `node ${id} ${joint.kind}`, `wire ${was} -> ${id}.a`, `wire ${from} -> ${id}.b`, `unwire ${to}`, `wire ${id}.${joint.out} -> ${to}`];
}

/** The line that has the movement `joined` makes go as far as the one that the cable into `moved` was part of. None where either is no movement. */
export function swingsOn(patch: CoreDoc, moved: string, joined: readonly string[]): string[] {
    const joints = jointsOf(patch);
    let [was] = splitRef(moved);
    while (joints.has(was) && !isSway(patch, was)) [was] = splitRef(joints.get(was)!);
    const depth = isSway(patch, was) ? patch.nodes.get(was)!.sets.get('depth') : undefined;
    const now = joined.map((line) => line.split(' ')).find(([op, , kind]) => op === 'node' && kind === SWAY_KIND)?.[1];
    return depth !== undefined && now ? [`set ${now}.depth ${depth}`] : [];
}

/**
 * The lines that take a track's mix off the output `to` belongs to, and put
 * it on the track's own sound: with a second sound in that output, the
 * track's level and mute would turn both.
 */
export function ownMixLines(patch: CoreDoc, to: string, name: (base: string) => string): string[] {
    const [out] = splitRef(to);
    // What moves the output's volume stays there, for all that is heard.
    const volume = holdOf(patch, `${out}.volume`);
    const fader = patch.wires.get(volume);
    if (!fader) return [];
    const [track, port] = splitRef(fader);
    if (port !== 'gain' || patch.nodes.get(track)?.kind !== 'timeline.track') return [];
    const gain = name(`${track}-gain`);
    return [
        `node ${gain} audio.gain glide=0.01`,
        `wire ${patch.wires.get(to)!} -> ${gain}.audio`,
        `wire ${track}.level -> ${gain}.gain`,
        `unwire ${volume}`,
        ...(patch.wires.get(`${out}.mute`) === `${track}.muted` ? [`unwire ${out}.mute`] : []),
        `unwire ${to}`,
        `wire ${gain}.audio -> ${to}`,
    ];
}

/** The wires of the node `id` that it cannot keep as a `kind`, by the input each goes into: `fit` in `core/oj-core/src/patch.rs`. */
function unfit(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, id: string, kind: string): string[] {
    const [old, next] = [kinds.get(patch.nodes.get(id)!.kind), kinds.get(kind)];
    if (!old || !next) return [];
    const lost = (side: 'in' | 'out', ref: string) => {
        const [node, name] = splitRef(ref);
        if (node !== id) return false;
        const [was, now] = [old, next].map((one) => one[side].find((port) => port.name === name));
        return !now || Boolean(was && (was.flow !== now.flow || was.type !== now.type));
    };
    return [...patch.wires].flatMap(([to, from]) => (lost('in', to) || lost('out', from) ? [to] : []));
}

/** The patch as `lines` leave it: with `kinds`, without the wires that a node given another kind loses. Lines that are no op of a patch change nothing. */
export function patchAfter(patch: CoreDoc, lines: Iterable<string>, kinds?: ReadonlyMap<string, Kind>): CoreDoc {
    const after: CoreDoc = { ...patch, nodes: new Map(patch.nodes), wires: new Map(patch.wires) };
    for (const line of lines) {
        let op: CoreOp | null = null;
        try {
            op = parseOp(line);
        } catch {
            continue;
        }
        if (op?.op === 'node') after.nodes.set(op.id, { kind: op.kind, sets: new Map(op.sets) });
        else if (op?.op === 'kind' && after.nodes.has(op.id)) {
            for (const to of kinds ? unfit(after, kinds, op.id, op.kind) : []) after.wires.delete(to);
            after.nodes.set(op.id, { ...after.nodes.get(op.id)!, kind: op.kind });
        }
        else if (op?.op === 'wire') after.wires.set(op.to, op.from);
        else if (op?.op === 'unwire') after.wires.delete(op.to);
        else if (op?.op === 'set' || op?.op === 'unset') {
            const [id, port] = splitRef(op.ref);
            const node = after.nodes.get(id);
            if (!node) continue;
            const sets = new Map(node.sets);
            if (op.op === 'set') sets.set(port, op.value);
            else sets.delete(port);
            after.nodes.set(id, { ...node, sets });
        } else if (op?.op === 'del') {
            after.nodes.delete(op.id);
            for (const [to, from] of after.wires) if (splitRef(to)[0] === op.id || splitRef(from)[0] === op.id) after.wires.delete(to);
        }
    }
    return after;
}

/**
 * `lines` without the cables that are as they ask already: the keyboard's may
 * have moved by itself since a step of undo was made (`keyboardInHand.ts`).
 */
export function leftToDo(patch: CoreDoc, lines: readonly string[]): string[] {
    const wires = new Map(patch.wires);
    /** Nodes the lines make, take away or swap: what goes into them is not what it was. */
    const remade = new Set(lines.flatMap((line) => /^(?:node|del|kind) (\S+)/.exec(line)?.[1] ?? []));
    const fresh = (ref: string | undefined) => ref !== undefined && remade.has(splitRef(ref)[0]);
    return lines.filter((line) => {
        const wire = /^wire (\S+) -> (\S+)$/.exec(line);
        const from = wire?.[1];
        const to = wire?.[2] ?? /^unwire (\S+)$/.exec(line)?.[1];
        if (to === undefined) return true;
        if (!fresh(from) && wires.get(to) === from && (from === undefined || !fresh(to))) return false;
        if (from === undefined) wires.delete(to);
        else wires.set(to, from);
        return true;
    });
}

/**
 * What goes with `lines`, so that no joint is left over (of the patch, or
 * `made` by the lines): one that lost a wire gives its place to the other,
 * and one that has none, or leads nowhere, goes. A dial that nothing moves
 * any more is turned by what turned it. `keep` stays all the same. A node
 * given another kind lets go of what does not fit that, as `kinds` say.
 */
export function tidyLines(patch: CoreDoc, lines: readonly string[], made: readonly string[] = [], keep?: string, kinds?: ReadonlyMap<string, Kind>): string[] {
    const joints = [...jointsOf(patch).keys(), ...made].filter((id) => id !== keep);
    if (!joints.length) return [];
    let after = patchAfter(patch, lines, kinds);
    const more: string[] = [];
    const say = (...next: string[]) => {
        more.push(...next);
        after = patchAfter(after, next);
    };
    for (let again = true; again;) {
        again = false;
        const whole = jointsOf(after);
        for (const id of joints) {
            if (whole.has(id) || !ENDS.has(after.nodes.get(id)?.kind ?? '')) continue;
            const reads = [...after.wires].filter(([, from]) => splitRef(from)[0] === id).map(([to]) => to);
            const ends = endsOf(after, id);
            const left = ends.map((end) => after.wires.get(end)).filter((from) => from !== undefined);
            // All are there, and more than one input hears them: it stays, as a card.
            if (left.length === ends.length && reads.length) continue;
            // The cable moves over before the joint goes: a sound that is held goes on.
            const stays = isSway(after, id) ? after.wires.get(`${id}.${HOLD}`) : left.length === 1 && ends.length === 2 ? left[0] : undefined;
            say(...(stays ? reads.flatMap((to) => [`unwire ${to}`, `wire ${stays} -> ${to}`]) : []), `del ${id}`);
            again = true;
        }
    }
    return more;
}

/**
 * Nodes to be put in a group, with the joints that belong inside: those that
 * add up only what is chosen, and those between something chosen and an
 * input that is chosen too. Movement stays at the dial it moves: that is
 * where how far it goes is seen and pulled, unless all it comes from is
 * chosen with the dial.
 */
export function withJoints(patch: CoreDoc, chosen: Iterable<string>): string[] {
    const inside = new Set(chosen);
    const joints = jointsOf(patch);
    const added = [...joints.keys()].filter((id) => {
        const feeds = allEndsOf(patch, id).flatMap((end) => wiresInto(patch, end, joints)).map(({ from }) => inside.has(splitRef(from)[0]));
        let [hears] = splitRef(joints.get(id)!);
        for (const seen = new Set<string>(); joints.has(hears) && !seen.has(hears); [hears] = splitRef(joints.get(hears)!)) seen.add(hears);
        if (!feeds.length) return false;
        return isSway(patch, id) ? feeds.every(Boolean) && inside.has(hears) : feeds.every(Boolean) || (feeds.some(Boolean) && inside.has(hears));
    });
    return [...new Set([...inside, ...added])];
}
