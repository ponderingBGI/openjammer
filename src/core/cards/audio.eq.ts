import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'EQ',
    words: 'equalizer, equaliser, bass boost, treble, middle, tone, parametric, channel eq',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    folded: ['mid_q'],
    pictured: ['low', 'low_freq', 'mid', 'mid_freq', 'high', 'high_freq'],
} satisfies Card;
