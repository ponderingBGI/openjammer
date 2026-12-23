/**
 * Two cables in one socket. An input of the core has one wire, so where two
 * sounds (or the notes of two keyboards) go into one input, a node adds them
 * up on the way: an `audio.mix` or a `note.mix`. That node is no card: the
 * canvas and the assistant's text show the cables it joins, and pulling one
 * out leaves the other as it was, with no node between.
 *
 * Every node of these kinds that has both its inputs wired and leads to one
 * place is such a joint, whoever made it.
 */

import { parseOp, splitRef, type CoreDoc, type CoreOp, type Kind, type KindPort } from './protocol';

/** What adds two of a kind of signal up: by the flow and type of the input they go into. */
const JOINTS: Readonly<Record<string, { kind: string; out: string }>> = {
    'stream audio': { kind: 'audio.mix', out: 'audio' },
    'event note': { kind: 'note.mix', out: 'notes' },
};
export const JOINT_KINDS: ReadonlySet<string> = new Set(Object.values(JOINTS).map(({ kind }) => kind));

/** The joints of a patch, each with the input it leads to. */
export function jointsOf(patch: CoreDoc): Map<string, string> {
    const leads = new Map<string, string>();
    const more = new Set<string>();
    for (const [to, from] of patch.wires) {
        const [id] = splitRef(from);
        if (!JOINT_KINDS.has(patch.nodes.get(id)?.kind ?? '')) continue;
        if (leads.has(id)) more.add(id);
        leads.set(id, to);
    }
    for (const id of leads.keys()) if (more.has(id) || !patch.wires.has(`${id}.a`) || !patch.wires.has(`${id}.b`)) leads.delete(id);
    return leads;
}

/** Whether cables add up in the input `to`, and what adds them. */
function jointFor(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, to: string) {
    const [node, name] = splitRef(to);
    const port: KindPort | undefined = kinds.get(patch.nodes.get(node)?.kind ?? '')?.in.find((one) => one.name === name);
    const joint = port && JOINTS[`${port.flow} ${port.type}`];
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
            into(`${id}.a`);
            into(`${id}.b`);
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

/** The nodes whose signal reaches the output `from`, along wires of the flow it has. */
function feeding(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, from: string, flow: string): Set<string> {
    const found = new Set<string>();
    const left = [splitRef(from)[0]];
    for (let id = left.pop(); id !== undefined; id = left.pop()) {
        for (const port of kinds.get(patch.nodes.get(id)?.kind ?? '')?.in ?? []) {
            const wire = port.flow === flow ? patch.wires.get(`${id}.${port.name}`) : undefined;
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
 * in its place where the input takes one alone (a value, a picture). A sound
 * that `from` is made of gives its place too, unless `keeps` says otherwise:
 * the effect put between a drum and the speaker, not both. `name` gives a
 * new node its id.
 */
export function wireLines(
    patch: CoreDoc,
    kinds: ReadonlyMap<string, Kind>,
    from: string,
    to: string,
    name: (base: string) => string,
    keeps: (from: string) => boolean = () => false,
): string[] {
    if (!patch.wires.has(to)) return [`wire ${from} -> ${to}`];
    const there = wiresInto(patch, to);
    if (there.some((wire) => wire.from === from)) return [];
    const joint = jointFor(patch, kinds, to);
    if (!joint) return [`unwire ${to}`, `wire ${from} -> ${to}`];
    const parts = feeding(patch, kinds, from, joint.flow);
    const gone = there.filter((wire) => parts.has(splitRef(wire.from)[0]) && !keeps(wire.from)).map((wire) => `unwire ${wire.to}`);
    // A joint that `to` itself goes into is about to have its cable again.
    const alone = [...gone, ...tidyLines(patch, gone, [], splitRef(to)[0])];
    const left = patchAfter(patch, alone);
    if (!left.wires.has(to)) return [...alone, `wire ${from} -> ${to}`];
    alone.push(...ownMixLines(left, to, name));
    const was = patchAfter(patch, alone).wires.get(to)!;
    const id = name('mix');
    return [...alone, `unwire ${to}`, `node ${id} ${joint.kind}`, `wire ${was} -> ${id}.a`, `wire ${from} -> ${id}.b`, `wire ${id}.${joint.out} -> ${to}`];
}

/**
 * The lines that take a track's mix off the output `to` belongs to, and put
 * it on the track's own sound: with a second sound in that output, the
 * track's level and mute would turn both.
 */
function ownMixLines(patch: CoreDoc, to: string, name: (base: string) => string): string[] {
    const [out] = splitRef(to);
    const fader = patch.wires.get(`${out}.volume`);
    if (!fader) return [];
    const [track, port] = splitRef(fader);
    if (port !== 'gain' || patch.nodes.get(track)?.kind !== 'timeline.track') return [];
    const gain = name(`${track}-gain`);
    return [
        `unwire ${out}.volume`,
        ...(patch.wires.get(`${out}.mute`) === `${track}.muted` ? [`unwire ${out}.mute`] : []),
        `node ${gain} audio.gain glide=0.01`,
        `unwire ${to}`,
        `wire ${patch.wires.get(to)!} -> ${gain}.audio`,
        `wire ${gain}.audio -> ${to}`,
        `wire ${track}.level -> ${gain}.gain`,
    ];
}

/** The patch as `lines` leave it, as far as its nodes and wires go. Lines that are no op of a patch change neither. */
export function patchAfter(patch: CoreDoc, lines: Iterable<string>): CoreDoc {
    const after: CoreDoc = { ...patch, nodes: new Map(patch.nodes), wires: new Map(patch.wires) };
    for (const line of lines) {
        let op: CoreOp | null = null;
        try {
            op = parseOp(line);
        } catch {
            continue;
        }
        if (op?.op === 'node') after.nodes.set(op.id, { kind: op.kind, sets: new Map(op.sets) });
        else if (op?.op === 'kind' && after.nodes.has(op.id)) after.nodes.set(op.id, { ...after.nodes.get(op.id)!, kind: op.kind });
        else if (op?.op === 'wire') after.wires.set(op.to, op.from);
        else if (op?.op === 'unwire') after.wires.delete(op.to);
        else if (op?.op === 'del') {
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
        if (to === undefined || fresh(from)) return true;
        if (wires.get(to) === from && (from === undefined || !fresh(to))) return false;
        if (from === undefined) wires.delete(to);
        else wires.set(to, from);
        return true;
    });
}

/**
 * What goes with `lines`, so that no joint is left over (of the patch, or
 * `made` by the lines): one that lost a wire gives its place to the other,
 * and one that has none, or leads nowhere, goes. `keep` stays all the same.
 */
export function tidyLines(patch: CoreDoc, lines: readonly string[], made: readonly string[] = [], keep?: string): string[] {
    const joints = [...jointsOf(patch).keys(), ...made].filter((id) => id !== keep);
    if (!joints.length) return [];
    let after = patchAfter(patch, lines);
    const more: string[] = [];
    const say = (...next: string[]) => {
        more.push(...next);
        after = patchAfter(after, next);
    };
    for (let again = true; again;) {
        again = false;
        const whole = jointsOf(after);
        for (const id of joints) {
            if (whole.has(id) || !JOINT_KINDS.has(after.nodes.get(id)?.kind ?? '')) continue;
            const reads = [...after.wires].filter(([, from]) => splitRef(from)[0] === id).map(([to]) => to);
            const left = [after.wires.get(`${id}.a`), after.wires.get(`${id}.b`)].filter((from) => from !== undefined);
            // Both are there, and more than one input hears them: it stays, as a card.
            if (left.length === 2 && reads.length) continue;
            say(`del ${id}`, ...(left.length === 1 ? reads.map((to) => `wire ${left[0]} -> ${to}`) : []));
            again = true;
        }
    }
    return more;
}

/**
 * Nodes to be put in a group, with the joints that belong inside: those that
 * add up only what is chosen, and those between something chosen and an
 * input that is chosen too.
 */
export function withJoints(patch: CoreDoc, chosen: Iterable<string>): string[] {
    const inside = new Set(chosen);
    const joints = jointsOf(patch);
    const added = [...joints.keys()].filter((id) => {
        const feeds = ['a', 'b'].flatMap((port) => wiresInto(patch, `${id}.${port}`, joints)).map(({ from }) => inside.has(splitRef(from)[0]));
        let [hears] = splitRef(joints.get(id)!);
        for (const seen = new Set<string>(); joints.has(hears) && !seen.has(hears); [hears] = splitRef(joints.get(hears)!)) seen.add(hears);
        return feeds.length > 0 && (feeds.every(Boolean) || (feeds.some(Boolean) && inside.has(hears)));
    });
    return [...new Set([...inside, ...added])];
}
