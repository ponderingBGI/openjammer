import type { Card } from './card';

export default {
    words: 'chords, harmony, harmonizer, one finger chords, triad, chord player',
    remark: 'plays a whole chord of the key for each single note, so one finger or a bass line is enough: put it between the keys (or the track) and the instrument, and set key and scale to those of the song',
    ready: {
        Strum: { words: 'strummed, strumming, strum chords, guitar chords', sets: { strum: 0.03 } },
    },
} satisfies Card;
