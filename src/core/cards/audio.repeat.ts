import { PICTURE_HEIGHT, type Card } from './card';

/** The transport's own, with no wire. */
const SONG = ['playing', 'position', 'bpm'];

export default {
    name: 'Beat repeat',
    words: 'stutter, roll, loop roll, beat roll, buffer, glitch, freeze, build up',
    remark: 'does something only while `held` is on: a button to hold down, for a hand or a pad. Leave it off when you add it',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    panelDials: ['held'],
    panelInputs: ['held', ...SONG],
    inputsWhenWired: SONG,
} satisfies Card;
