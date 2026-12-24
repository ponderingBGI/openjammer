/**
 * The master (`audio.master`): what all of a song goes through last, right
 * before the speaker. What is brought in later is heard through it too, and an
 * effect for the whole song stands before it, so that nothing gets past its
 * ceiling. A cable a person draws to the speaker by hand goes where they put it.
 */

import { wiresInto } from './joins';
import { splitRef, type CoreDoc } from './protocol';

export const MASTER = 'audio.master';

/** The input of the master that takes a finished song to compare with, and the switch that lets it be heard. */
export const BESIDE = 'against';
export const COMPARE = 'compare';

/** The master right before the speaker `speaker`, if there is one. */
export function masterOf(patch: CoreDoc, speaker: string): string | undefined {
    return wiresInto(patch, `${speaker}.audio`).map(({ from }) => splitRef(from)[0]).find((node) => patch.nodes.get(node)?.kind === MASTER);
}

/** The input what is new goes into to be heard from the speaker `speaker`: its own, or its master's. */
export const heardThrough = (patch: CoreDoc, speaker: string): string => `${masterOf(patch, speaker) ?? speaker}.audio`;

/** The patch ops that lead the sound of the track node `node` to a master, to be compared with. None when it goes somewhere already, or no master is free. */
export function besideLines(patch: CoreDoc, node: string): string[] {
    if (!patch.nodes.has(node) || [...patch.wires.values()].includes(`${node}.audio`)) return [];
    const master = [...patch.nodes].find(([id, { kind }]) => kind === MASTER && !patch.wires.has(`${id}.${BESIDE}`))?.[0];
    return master ? [`wire ${node}.audio -> ${master}.${BESIDE}`] : [];
}
