/**
 * The master (`audio.master`): what all of a song goes through last, right
 * before the speaker. What is brought in later is heard through it too, and an
 * effect for the whole song stands before it, so that nothing gets past its
 * ceiling. A cable a person draws to the speaker by hand goes where they put it.
 */

import { wiresInto } from './joins';
import { splitRef, type CoreDoc } from './protocol';

export const MASTER = 'audio.master';

/** The master right before the speaker `speaker`, if there is one. */
export function masterOf(patch: CoreDoc, speaker: string): string | undefined {
    return wiresInto(patch, `${speaker}.audio`).map(({ from }) => splitRef(from)[0]).find((node) => patch.nodes.get(node)?.kind === MASTER);
}

/** The input what is new goes into to be heard from the speaker `speaker`: its own, or its master's. */
export const heardThrough = (patch: CoreDoc, speaker: string): string => `${masterOf(patch, speaker) ?? speaker}.audio`;
