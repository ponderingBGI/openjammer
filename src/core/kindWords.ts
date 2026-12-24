/**
 * What people call the things the engine has, for the field on the canvas: a
 * musician types "mic", "drums" or "tempo", not the name a kind was given.
 * Each word names its kind as its own name does (`Action.aka`), so Enter adds
 * it. A word that fits several kinds names each of them.
 */

import { fromCards } from './cards';
import { recordedOf, wordsOf } from './recorded';

/** By kind, separated by commas: a word can be two. */
const WORDS: Readonly<Record<string, string>> = {
    ...fromCards((card) => card.words),
    'audio.organ': 'drawbars, tonewheel',
    'keys.in': 'keyboard, computer keyboard, typing keyboard, qwerty',
    'midi.in': 'midi keyboard, controller, launchpad, connect keyboard, plug in keyboard',
    'audio.gain': 'volume, loudness, louder, quieter, softer, turn up, turn down, fader, boost, amplifier',
    'audio.filter': 'wah, high pass, highpass, band pass, low cut, high cut, tone',
    'audio.compressor': 'compression, compress, punch, glue, leveler, sustain pedal, dynamics',
    'audio.duck': 'sidechain, side chain, ducking, pump, pumping, ducker',
    'audio.limiter': 'maximizer, loud, dynamics',
    'audio.master': 'mastering, loudness, lufs, limiter, maximizer, loud, reference, finish',
    'audio.multiply': 'ring modulator, vca',
    'audio.looper': 'loop pedal, loop station, loops, overdub, live looping',
    'audio.sampler': 'mpc, pads',
    'note.steps': 'sequencer, step sequencer, pattern, melody, beat, swing, groove, shuffle',
    'ctl.morph': 'fader, two moods, scenes, scene, crossfader, snapshot, macro, transition, octatrack',
};

const listed = (words: string) => words.split(',').map((word) => word.trim());

/** What people call a kind, beside its name: an instrument by the one table of them (`recorded.ts`). */
export function wordsForKind(kind: string): readonly string[] {
    const recorded = recordedOf(kind);
    if (recorded) return wordsOf(recorded);
    return WORDS[kind] ? listed(WORDS[kind]) : [];
}
