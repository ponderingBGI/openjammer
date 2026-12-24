import type { Card } from './card';
import { ROW_OUTPUTS } from '../keysModes';

export default {
    name: 'Keys',
    words: 'keyboard, computer keyboard, typing keyboard, qwerty',
    remark: 'what the person plays, on the computer keyboard and on MIDI keys; it plays everything wired from it, so wire from the one that is there and add no second. The letters are shortcuts until it is on: when they are to play now, end with `keys on`, and say that Esc makes them shortcuts again',
    panel: { extraHeight: 150, width: 300 },
    panelOutputs: ['bend', 'wheel', 'sustain', 'control'],
    folded: ['channel', 'cc'],
    outputsWhenWired: ROW_OUTPUTS,
} satisfies Card;
