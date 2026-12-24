import type { Card } from './card';

export default {
    name: 'Compare pictures',
    words: 'same, difference',
    // Two pictures are there or they are not: that is seen on the canvas.
    panelOutputs: ['valid'],
} satisfies Card;
