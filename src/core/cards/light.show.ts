import type { Card } from './card';

export default {
    name: 'Light show',
    words: 'stage lights, lighting, disco, dmx, chase, colours',
    remark: 'lamps that move with the song by themselves: set look for each part of the song (an automation lane does it), hue and spread for its colours, singer=1 to keep the first lamp a steady warm white; wire picture into a light.out',
    panel: { extraHeight: 170, width: 256 },
    tallAtRest: 330,
    panelInputs: ['look'],
    panelOutputs: ['picture'],
    folded: ['rate', 'change', 'fade', 'playing', 'position', 'bpm', 'per_bar'],
} satisfies Card;
