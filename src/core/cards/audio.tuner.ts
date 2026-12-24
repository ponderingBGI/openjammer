import { PICTURE_HEIGHT, type Card } from './card';

export default {
    words: 'tune, tuning, guitar tuner, pitch, in tune, chromatic tuner',
    remark: 'only listens: wire the sound to tune into it beside where it goes already, and nothing out of it is needed',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    panelOutputs: ['key', 'cents'],
    folded: ['a4'],
} satisfies Card;
