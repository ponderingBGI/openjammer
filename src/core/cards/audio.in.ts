import type { Card } from './card';

export default {
    name: 'Microphone',
    words: 'sound in, mic, input, line in, vocals, singing, record voice, record vocals, record singing, record guitar, record an instrument',
    remark: 'the microphone; it stays closed until the person plucks the string on its card, so say that when you add one',
    panel: { extraHeight: 84, width: 258 },
    panelInputs: ['mute'],
    panelOutputs: ['peak'],
    folded: ['channel'],
    inputsWhenWired: ['mute'],
} satisfies Card;
