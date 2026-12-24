import { PICTURE_HEIGHT, type Card } from './card';

export default {
    words: 'space, ambience',
    ready: {
        Hall: { words: 'concert hall, church, cathedral, big reverb, long reverb', sets: { size: 0.9, damping: 0.35, mix: 0.35 } },
        Room: { words: 'small room, small reverb, short reverb', sets: { size: 0.2, damping: 0.6, mix: 0.25 } },
    },
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    pictured: ['size', 'damping', 'mix'],
} satisfies Card;
