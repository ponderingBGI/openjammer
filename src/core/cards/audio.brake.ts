import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'Tape stop',
    words: 'brake, vinyl brake, vinyl stop, record stop, turntable stop, power down, spin down',
    remark: 'does something only while `held` is on: a button to hold down, for a hand or a pad. Leave it off when you add it',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    panelDials: ['held'],
    panelInputs: ['held'],
} satisfies Card;
