import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'Pitch correction',
    words: 'autotune, auto-tune, pitch correction, sing in tune, vocal tuning, melodyne, t-pain',
    remark: 'puts one voice in tune live: set key and scale to those of the song, and where no key is known leave all_keys, since a wrong scale pulls right notes off; time=0 is the hard robotic effect. It goes before a reverb or a delay, never after',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    pictured: ['amount', 'time'],
} satisfies Card;
