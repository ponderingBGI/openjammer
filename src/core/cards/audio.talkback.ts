import { PICTURE_HEIGHT, type Card } from './card';

/** Pressed by Openjammer, to say how it went. */
const WENT = ['heard', 'done', 'failed'];

export default {
    name: 'Talk to the assistant',
    words: 'talkback, microphone to the assistant, voice control, push to talk, AI microphone, speak to the AI, ask by voice',
    remark: 'stands between a microphone and all that it goes to: while `held` is on, by a pad, a button or a pedal, what is said goes to you and the audience hears nothing. Openjammer listens to `said` by itself. For whoever has no screen wire `signal` to their headphones, never to the speakers of the room',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    panelDials: ['held'],
    panelInputs: ['held', ...WENT],
    folded: ['level'],
    inputsWhenWired: ['press', ...WENT],
    outputsWhenWired: ['talking'],
} satisfies Card;
