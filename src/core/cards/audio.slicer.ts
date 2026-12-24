import type { Card } from './card';

export default {
    words: 'chop, chop a sample, chop samples, slice, slice a loop, chopper, mpc, pads, break, breakbeat, sample chop',
    remark: 'chops a sample: give it the sample of the card that has it, and it is cut at its hits by itself, as many as `slices`; the answer says what each piece is and its key, so that a track can play them (leave hits alone; even=1 for pieces of one length)',
    panel: { extraHeight: 104, width: 240 },
    tallAtRest: 300,
    panelInputs: ['sample', 'start', 'end', 'hits'],
    plays: ['sample'],
    inputsWhenWired: ['sample', 'start', 'end', 'hits'],
    folded: ['first', 'speed', 'held', 'cut', 'even'],
} satisfies Card;
