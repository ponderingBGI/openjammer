import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'Pitch shift',
    words: 'pitch shifter, pitch shift, octaver, octave pedal, octave up, octave down, whammy, harmonizer, transpose, detune',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    folded: ['fine'],
    pictured: ['shift', 'mix'],
} satisfies Card;
