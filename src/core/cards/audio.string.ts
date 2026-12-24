import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'Plucked string',
    words: 'string, karplus',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    folded: ['transpose', 'release', 'pedal'],
    pictured: ['damping', 'attack', 'level'],
} satisfies Card;
