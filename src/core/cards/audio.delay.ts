import { PICTURE_HEIGHT, type Card } from './card';

export default {
    words: 'echo, tape echo',
    ready: {
        Slapback: { words: 'slap back, slap delay, short delay, rockabilly, short echo', sets: { time: 0.11, feedback: 0.1, mix: 0.35 } },
        'Dub delay': { words: 'dub, long delay', sets: { time: 0.375, feedback: 0.7, mix: 0.35 } },
    },
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    pictured: ['time', 'feedback', 'mix'],
} satisfies Card;
