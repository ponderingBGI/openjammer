import type { Card } from './card';

export default {
    words: 'chop, slice, chopper, mpc, pads, break, breakbeat, sample chop',
    panel: { extraHeight: 104, width: 240 },
    tallAtRest: 335,
    panelInputs: ['sample', 'start', 'end'],
    folded: ['first', 'speed', 'held', 'cut'],
} satisfies Card;
