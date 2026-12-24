import type { Card } from './card';

export default {
    words: 'sound file, audio file, one shot, wav, mp3',
    panel: { extraHeight: 104, width: 240 },
    tallAtRest: 300,
    panelInputs: ['sample', 'start', 'end'],
    plays: ['sample'],
    inputsWhenWired: ['sample', 'start', 'end'],
} satisfies Card;
