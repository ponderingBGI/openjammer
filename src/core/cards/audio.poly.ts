import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'Synth',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    folded: ['bend', 'range', 'sustain'],
    pictured: ['attack', 'release', 'level'],
} satisfies Card;
