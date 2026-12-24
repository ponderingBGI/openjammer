import { PICTURE_HEIGHT, type Card } from './card';

export default {
    words: 'thicken, detune, ensemble, vibrato, juno, dimension, doubler',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    // With a short delay and feedback it is a flanger, which has a card of its own.
    folded: ['delay', 'feedback'],
    pictured: ['rate', 'depth'],
} satisfies Card;
