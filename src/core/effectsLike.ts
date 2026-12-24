/**
 * The effects of a track made like another: each of its own, set and turned
 * like the original's, so that the two are two channels of a mixing desk and
 * the fader of one moves nothing of the other. An effect that more than one
 * sound goes through is shared, and stays so.
 */

import { afterStrip } from './backstage';
import { hears, jointsOf, SEND_KIND } from './joins';
import { MASTER } from './master';
import { effectOf, endOf, kindOf, type Wired } from './passes';
import { splitRef, type CoreDoc } from './protocol';

export const LOOPER = 'audio.looper';

/**
 * The effects the sound `from` goes through alone, in their order, and the
 * input that hears it behind them and its mix. The master is the whole song's,
 * and what a looper holds is played once. Those of `but` are passed by.
 */
export function effectsAlone(model: Wired, from: string, but: ReadonlySet<string> = new Set()): { effects: string[]; to?: string } {
    const { patch } = model;
    const effects: string[] = [];
    const seen = new Set<string>();
    for (let at = from; ;) {
        const [to, ...more] = hears(patch, afterStrip(patch, at)).filter((input) => patch.nodes.get(splitRef(input)[0])?.kind !== SEND_KIND);
        if (to === undefined) return { effects };
        const [node, port] = splitRef(to);
        const kind = kindOf(model, node);
        const passes = effectOf(kind);
        if (more.length || passes?.in.name !== port || kind?.id === MASTER || kind?.id === LOOPER || seen.has(node)) return { effects, to: endOf(jointsOf(patch), to) };
        seen.add(node);
        if (!but.has(node)) effects.push(node);
        at = `${node}.${passes.out.name}`;
    }
}

/** The lines by which what turns `node` in `was` turns its `copy` too, but for the input `but`, each through joints of its own: one of two dials would be a card. */
export function turnedLike(was: CoreDoc, here: CoreDoc, node: string, copy: string, but: string, name: (base: string) => string): string[] {
    const joints = jointsOf(was);
    const wires = [...was.wires];
    const into = (from: string, to: string, except?: string): string[] => wires.flatMap(([end, source]) => {
        const [target, port] = splitRef(end);
        if (target !== from || port === except) return [];
        const [id, output] = splitRef(source);
        const joint = joints.has(id) ? was.nodes.get(id) : undefined;
        if (!joint) return here.nodes.has(id) ? [`wire ${source} -> ${to}.${port}`] : [];
        const own = name(id.replace(/\d+$/, '') || id);
        return [nodeLine(own, joint), ...into(id, own), `wire ${own}.${output} -> ${to}.${port}`];
    });
    return into(node, copy, but);
}

/** A node like another, as an edit writes it. */
export const nodeLine = (id: string, { kind, sets }: { kind: string; sets: ReadonlyMap<string, string> }): string => [`node ${id} ${kind}`, ...[...sets].map(([port, value]) => `${port}=${value}`)].join(' ');
