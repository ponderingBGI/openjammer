import { PICTURE_HEIGHT, type Card } from './card';

/** Pressed by Openjammer, to say how it went. */
const WENT = ['heard', 'done', 'failed', 'ended'];

export default {
    name: 'Talk to the assistant',
    words: 'talkback, microphone to the assistant, voice control, push to talk, AI microphone, speak to the AI, ask by voice, call the assistant, voice call, assistant in my headphones',
    remark: 'stands between a microphone and all that it goes to: while `held` is on, by a pad, a button or a pedal, what is said goes to you and the audience hears nothing. A press on `call`, by a pad too, begins a call and the next one ends it: you hear them all the while and speak back. Openjammer listens to `said` and gives your voice to `voice` by itself: wire neither. What they are to hear alone comes out of `ears`: wire it to an audio.cue on their headphones, never to the speakers of the room, and what they hear there anyway, the song, into `mix`',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    panelDials: ['held'],
    panelInputs: ['held', 'call', ...WENT],
    folded: ['level'],
    panelOutputs: ['calling'],
    inputsWhenWired: ['press', 'voice', ...WENT],
    outputsWhenWired: ['talking', 'calling'],
} satisfies Card;
