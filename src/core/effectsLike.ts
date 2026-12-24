/**
 * The effects of a track made like another: each of its own, set and turned
 * like the original's, so that the two are two channels of a mixing desk and
 * the fader of one moves nothing of the other. An effect that more than one
 * sound goes through is shared, and stays so.
 */

import { afterStrip } from './backstage';
import { hears, jointsOf, SEND_KIND } from './joins';
import { MASTER } from './master';
import { effectOf, endOf, isSound, kindOf, type Wired } from './passes';
import { splitRef, type CoreDoc } from './protocol';

export const LOOPER = 'audio.looper';
const SPEAKER = 'audio.out';

/** Whether a sound that goes into `input` is heard: not where it is only listened to, as by a tuner, a dial it moves or a duck that steps back for it. */
function isHeard(model: Wired, input: string, seen: Set<string> = new Set()): boolean {
    const [node, port] = splitRef(input);
    if (seen.has(input)) return false;
    seen.add(input);
    const kind = kindOf(model, node);
    if (kind?.id === SPEAKER) return true;
    const passes = effectOf(kind);
    if (passes ? passes.in.name !== port : !kind?.in.some((one) => one.name === port && isSound(one))) return false;
    return (kind?.out ?? []).filter(isSound).some(({ name }) => hears(model.patch, `${node}.${name}`).some((next) => isHeard(model, next, seen)));
}

/**
 * The effects the sound `from` goes through alone, in their order, and the
 * inputs it is heard by behind them and its mix. The master is the whole
 * song's, and what a looper holds is played once.
 */
export function effectsAlone(model: Wired, from: string): { effects: string[]; to: string[] } {
    const { patch } = model;
    const effects: string[] = [];
    for (let at = from; ;) {
        const inputs = hears(patch, afterStrip(patch, at)).filter((input) => patch.nodes.get(splitRef(input)[0])?.kind !== SEND_KIND && isHeard(model, input));
        const [node, port] = inputs.length === 1 ? splitRef(inputs[0]!) : ['', ''];
        const kind = kindOf(model, node);
        const passes = effectOf(kind);
        if (inputs.length !== 1 || passes?.in.name !== port || kind?.id === MASTER || kind?.id === LOOPER || effects.includes(node)) {
            const joints = jointsOf(patch);
            return { effects, to: [...new Set(inputs.map((to) => endOf(joints, to)))] };
        }
        effects.push(node);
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
