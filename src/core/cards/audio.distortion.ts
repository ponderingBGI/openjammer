import { PICTURE_HEIGHT, type Card } from './card';

export default {
    words: 'distort, overdrive, fuzz, drive, saturation, amp, guitar amp',
    remark: 'makes what a synth plays far louder: with level near 0.3 it stays about as loud as it was',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    pictured: ['drive', 'level'],
    starts: [['level', 0.3]],
} satisfies Card;
