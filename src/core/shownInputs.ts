/**
 * Inputs that a node's card sets on a panel of its own, by kind (a sampler's
 * zones, a recorder's Record, a looper's tape): there a socket is only a way to
 * wire one, so it shows once it is wired, and all of them while a wire is being
 * dragged (`NodeWrapper.tsx`). An input with a dial or a row has its socket there
 * (`faceInputs.ts`) and needs no rule; one the kind gains later shows.
 *
 * Outputs have the same rule in `shownOutputs.ts` (`OUTPUTS_WHEN_WIRED`).
 */

import { LOOPER_LAYERS, looperLayer, looperMute, MORPH_INPUTS, STEPS_CLOCK } from './liveFaces';
import { generatorOf, generatorShowsInput } from './corePictures';
import type { Kind } from './protocol';
import { RECORDED } from './recorded';

const HIDDEN: Readonly<Record<string, readonly string[]>> = {
    // `press` shows: it is the one a pedal or a pad goes to.
    'audio.looper': ['record', 'play', 'stop', 'pause', 'clear', 'undo', 'drop', 'back', 'beat', 'playing', 'position', 'bpm', ...Array.from({ length: LOOPER_LAYERS }, (_, i) => [looperMute(i + 1), looperLayer(i + 1)]).flat()],
    // As a looper's.
    'audio.player': ['song', 'play', 'stop', 'seek', 'loop', 'cue', 'bpm', 'first', 'clock', 'tempo', 'beats', 'bar'],
    // The strips have what each row is for.
    'audio.decks': ['go', 'cut', 'bars', 'first', ...Array.from({ length: 8 }, (_, i) => `level${i + 1}`), 'clock', 'tempo', 'beats', 'bar'],
    'audio.sampler': Array.from({ length: 8 }, (_, i) => [`zone${i + 1}`, `root${i + 1}`]).flat(),
    // The picker sets the family.
    'audio.voice': ['family'],
    // A keyboard brings its bend and its pedal along.
    ...Object.fromEntries(RECORDED.map(({ kind }) => [kind, ['pedal', 'bend', 'transpose']])),
    // Record and Stop fire start and stop; the gate is there to be wired.
    'audio.recorder': ['start', 'stop', 'gate'],
    'audio.in': ['mute'],
    // It follows the song with no wire.
    'note.steps': STEPS_CLOCK,
    'ctl.morph': MORPH_INPUTS,
    // A Photo's file is dropped, pasted or chosen on its picture.
    'picture.file': ['file'],
};

/**
 * What a kind hides. One that makes pictures from words (`corePictures.ts`) is
 * known by its ports: its card sets the words, the shape and the take, so only
 * the pictures it starts from show.
 */
function hiddenBy(kind: string | undefined, spec?: Kind): readonly string[] {
    const listed = kind && HIDDEN[kind];
    if (listed) return listed;
    const generator = spec && spec.id === kind ? generatorOf(spec) : null;
    return generator ? spec!.in.flatMap(({ name }) => (generatorShowsInput(generator, name) ? [] : [name])) : [];
}

/** How many inputs a fresh node of a kind hides, for the page's own layout to size its card: none of the `wired` ones. */
export function hiddenInputCount(kind: string, wired: Iterable<string> = [], spec?: Kind): number {
    const shown = new Set(wired);
    return hiddenBy(kind, spec).filter((input) => !shown.has(input)).length;
}

/** Whether an input shows its socket with no wire in it and none being dragged. */
export function inputShown(kind: string | undefined, input: string, spec?: Kind): boolean {
    return !hiddenBy(kind, spec).includes(input);
}
