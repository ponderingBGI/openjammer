/**
 * An effect taken out of its cable while the sound goes on, and one put into
 * a cable that is there. What passes a signal on says `passes.ts`: a sound
 * effect, or what does the same for notes. What turns its dials is its own and
 * stays with it.
 */

import { closedLines, effectOf, kindOf, noteEffectOf, type Through, type Wired } from './passes';
import type { Kind } from './protocol';

/** Where a signal goes through a card, or nothing: then it has no cable to go into. */
export const throughOf = (kind: Kind | undefined): Through | undefined => effectOf(kind) ?? noteEffectOf(kind);

/** The lines that take `node` out: what went into it goes to what heard it. None when nothing goes through it. */
export function looseLines(model: Wired, node: string): string[] {
    const passes = throughOf(kindOf(model, node));
    if (!passes) return [];
    const [into, out] = [`${node}.${passes.in.name}`, `${node}.${passes.out.name}`];
    const closed = closedLines(model, new Set([node]));
    const left = [...model.patch.wires].flatMap(([to, from]) => ((to === into || from === out) && !closed.includes(`unwire ${to}`) ? [`unwire ${to}`] : []));
    return [...closed, ...left];
}

/** The lines that put `node` on the wire into `to`; none when that is gone, or either of its sockets is taken by now. */
export function spliceLines(model: Wired, node: string, to: string): string[] {
    const { wires } = model.patch;
    const passes = throughOf(kindOf(model, node));
    const from = wires.get(to);
    if (!passes || !from) return [];
    const [into, out] = [`${node}.${passes.in.name}`, `${node}.${passes.out.name}`];
    if (wires.has(into) || [...wires.values()].includes(out)) return [];
    // Its input first: what is heard has its sound the moment it changes over.
    return [`wire ${from} -> ${into}`, `unwire ${to}`, `wire ${out} -> ${to}`];
}
