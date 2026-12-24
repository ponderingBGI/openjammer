import type { Card } from './card';

export default {
    words: 'arpeggiator, arpeggio, arpeggios, latch',
    remark: 'plays the chord that is held one key at a time, in time with the song by itself: put it between the keys and the instrument',
    folded: ['gate', 'hold', 'position', 'bpm'],
    socketOnly: ['position', 'bpm'],
} satisfies Card;
