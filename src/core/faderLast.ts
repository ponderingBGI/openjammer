/**
 * Where on a track's sound its mix stands: behind its effects, as on every
 * mixing desk, so that its level turns what is heard and not how hard it goes
 * into them, and its mute silences their tails too. Where the sound goes two
 * ways, as to a speaker and to an echo beside it, the mix stands before the
 * two part, and turns both.
 *
 * An edit that puts an effect on the sound or takes one off is followed by the
 * lines that move the mix along. A patch that has it elsewhere stays as it
 * sounds until its effects are changed.
 */

import { effectOf, kindOf } from './passes';
import { patchAfter } from './joins';
import { MASTER } from './master';
import { splitRef, type CoreDoc, type Kind } from './protocol';

type Kinds = ReadonlyMap<string, Kind>;

/** A track's mix on one sound: the pan and, behind it, the gain that its track node turns. */
interface Mix {
    pan: string;
    gain: string;
}

/** The inputs that hear the output `from`. */
const hears = (patch: CoreDoc, from: string): string[] => [...patch.wires].flatMap(([to, by]) => (by === from ? [to] : []));

/** The mixes of the track nodes of `patch`, those of `node` alone when it is said. */
export function mixesOf(patch: CoreDoc, node?: string): Mix[] {
    return [...patch.wires].flatMap(([to, from]) => {
        const [track, port] = splitRef(from);
        const [pan, turned] = splitRef(to);
        if (port !== 'pan' || turned !== 'pan' || (node === undefined ? patch.nodes.get(track)?.kind !== 'timeline.track' : track !== node)) return [];
        if (patch.nodes.get(pan)?.kind !== 'audio.pan') return [];
        const [next, ...more] = hears(patch, `${pan}.audio`).map((input) => splitRef(input)[0]);
        return next !== undefined && !more.length && patch.wires.get(`${next}.gain`) === `${track}.level` ? [{ pan, gain: next }] : [];
    });
}

/** What the sound of a mix passes on its way to it, the nearest first: its effects, and last what it comes from. */
export function wayTo(patch: CoreDoc, kinds: Kinds, { pan }: Mix): string[] {
    const way: string[] = [];
    for (let from = patch.wires.get(`${pan}.audio`); from !== undefined;) {
        const [node, port] = splitRef(from);
        if (way.includes(node)) break;
        way.push(node);
        const passes = effectOf(kindOf({ patch, kinds }, node));
        from = passes?.out.name === port ? patch.wires.get(`${node}.${passes.in.name}`) : undefined;
    }
    return way;
}

/** The output the mix belongs behind: the last of the effects its sound goes through alone. */
function homeOf(patch: CoreDoc, kinds: Kinds, mix: Mix): string | undefined {
    const root = wayTo(patch, kinds, mix).at(-1);
    let at = patch.wires.get(`${mix.pan}.audio`);
    // Back to where the sound comes from.
    for (let node = at && splitRef(at)[0]; node !== undefined && node !== root;) {
        at = patch.wires.get(`${node}.${effectOf(kindOf({ patch, kinds }, node))!.in.name}`)!;
        node = splitRef(at)[0];
    }
    /** What hears an output, as if the mix were not there. */
    const ends = (from: string) => hears(patch, from).flatMap((to) => (to === `${mix.pan}.audio` ? hears(patch, `${mix.gain}.audio`) : [to]));
    for (const seen = new Set<string>(); at !== undefined;) {
        const [to, ...more] = ends(at);
        if (to === undefined || more.length) return at;
        const [node, port] = splitRef(to);
        // The master is the whole song's, also while that is one track.
        if (patch.nodes.get(node)?.kind === MASTER) return at;
        const passes = effectOf(kindOf({ patch, kinds }, node));
        const out = passes?.in.name === port ? `${node}.${passes.out.name}` : undefined;
        // An effect that leads nowhere yet: the mix waits before it, and is still heard.
        if (out === undefined || seen.has(node) || !ends(out).length) return at;
        seen.add(node);
        at = out;
    }
    return at;
}

/** The lines that follow `lines`, so that each mix whose effects they change stands behind them. */
export function faderLines(patch: CoreDoc, kinds: Kinds, lines: readonly string[]): string[] {
    // Only a change of cables moves a mix, and most edits turn a dial.
    if (!lines.some((line) => /^(wire|unwire|del|kind|group|ungroup) /.test(line))) return [];
    const more: string[] = [];
    let after = patchAfter(patch, lines);
    const before = new Set(mixesOf(patch).map(({ pan }) => pan));
    for (const mix of mixesOf(after)) {
        const home = homeOf(after, kinds, mix);
        const now = after.wires.get(`${mix.pan}.audio`);
        if (home === undefined || home === now || (before.has(mix.pan) && homeOf(patch, kinds, mix) === home)) continue;
        // Each input with what it hears once the mix is taken out here and put in there.
        const wanted = new Map<string, string>();
        for (const to of hears(after, `${mix.gain}.audio`)) wanted.set(to, now!);
        for (const [to, from] of [...after.wires]) if (from === home && to !== `${mix.pan}.audio`) wanted.set(to, `${mix.gain}.audio`);
        wanted.set(`${mix.pan}.audio`, home);
        const moved = [...wanted].filter(([to, from]) => after.wires.get(to) !== from);
        const say = [...moved.map(([to]) => `unwire ${to}`), ...moved.map(([to, from]) => `wire ${from} -> ${to}`)];
        more.push(...say);
        after = patchAfter(after, say);
    }
    return more;
}
