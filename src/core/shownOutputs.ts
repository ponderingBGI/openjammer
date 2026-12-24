/** Which outputs of a kind its card lists as sockets, and when. */

import { isMappedOutput } from '../midi/controls';
import { ROW_OUTPUTS } from './keysModes';
import { MORPH_OUTPUTS } from './liveFaces';
import { JOB_OUTPUTS } from './corePictures';
import { PADS } from './drumPads';
import type { Kind } from './protocol';

/**
 * Outputs a kind's card shows as sockets only while a wire reads them, or
 * while a wire from an input is dragged (one that could end on them): the
 * rule `shownInputs.ts` keeps for inputs, for outputs. A `keys.in`'s rows:
 * its card stays as short as it was until a row is wired.
 */
export const OUTPUTS_WHEN_WIRED: Readonly<Record<string, readonly string[]>> = {
    'keys.in': ROW_OUTPUTS,
    // They play what the keys play until they have drums of their own.
    'midi.in': [PADS],
    // A dial that has joined is a line on its card.
    'ctl.morph': ['now', ...MORPH_OUTPUTS],
    // For what is told the meter, as a plugin is, with no cable.
    'ctl.transport': ['bar_start', 'per_bar', 'unit'],
    // The tape shows them.
    'audio.looper': ['state', 'layers', 'kept', 'position', 'loop', 'level'],
    // The wave shows them.
    'audio.player': ['playing', 'waiting', 'position', 'length', 'rate', 'beat', 'line'],
};

/** Whether an output of a kind shows on the card with no wire on it and none being dragged. How far a job is (`job`) does not. */
export function outputShownAtRest(kind: string | undefined, output: string, job = false): boolean {
    if (job && JOB_OUTPUTS.has(output)) return false;
    return !(kind && Object.hasOwn(OUTPUTS_WHEN_WIRED, kind) && OUTPUTS_WHEN_WIRED[kind].includes(output));
}

/** The notes of a plugin that is played for its sound. Many a synthesizer only repeats there what it was played, so its open card shows them. */
export const isAsideOutput = (kind: Pick<Kind, 'plugin'> | undefined, output: string): boolean => Boolean(kind?.plugin?.instrument && output === 'notes');

/** How many outputs of a kind a fresh node hides: the ones a map gives of a `midi.in`, which are its controls, a `keys.in`'s rows, or the notes of an instrument. */
export function hiddenOutputCount(kind: Pick<Kind, 'id' | 'clock' | 'plugin'> & { out: readonly { name: string }[] }): number {
    return kind.out.filter((port) => isMappedOutput(kind.id, port.name) || isAsideOutput(kind, port.name) || !outputShownAtRest(kind.id, port.name, kind.clock === 'job')).length;
}
