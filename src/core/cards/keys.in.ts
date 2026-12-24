import type { Card } from './card';
import { ROW_OUTPUTS } from '../keysModes';

export default {
    name: 'Keys',
    words: 'keyboard, computer keyboard, typing keyboard, qwerty',
    remark: 'what the person plays, on the computer keyboard and on MIDI keys; it plays everything wired from it, so wire from the one that is there and add no second. The letters are shortcuts until the person presses its number, 2 for the first: say so when they are to play',
    panel: { extraHeight: 150, width: 300 },
    panelOutputs: ['bend', 'wheel', 'sustain', 'control'],
    folded: ['channel', 'cc'],
    outputsWhenWired: ROW_OUTPUTS,
} satisfies Card;
