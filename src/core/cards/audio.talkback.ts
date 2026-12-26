import type { Card } from './card';

/** Pressed by Openjammer, to say how it went. */
const WENT = ['heard', 'done', 'failed', 'ended'];

export default {
    name: 'Assistant',
    words: 'reasoning level, how long the assistant thinks, voice of the assistant, assistant volume, AI voice, talk to the assistant, talkback, voice control, push to talk, AI microphone, speak to the AI, ask by voice, call the assistant, voice call, assistant in my headphones',
    remark: 'your own voice in the patch: `level` is how loud you speak, by a knob too, and a knob wired to `thinking` turns how long you think, from the quickest level of your model to the longest. One is enough, and only what comes out of `ears` need be wired: to the speaker, or to an audio.cue for their headphones alone. A press on `call`, by a pad too, begins talking, the next one mutes them while you go on, and one more has you hear them again: `press` is something else, one thing said between two presses. You hear them by the microphone of the computer. On a stage, a microphone the audience hears goes through it, into `audio` and out of `audio`: while they talk to you the audience hears nothing of it. What they hear in their headphones anyway goes into `mix`. Openjammer listens to `said` and gives your voice to `voice` by itself: wire neither',
    panel: { extraHeight: 112, width: 200 },
    panelInputs: ['call', 'thinking', 'held', 'press', ...WENT],
    folded: ['through'],
    panelOutputs: ['calling', 'thinks'],
    inputsWhenWired: ['audio', 'mix', 'held', 'press', 'voice', ...WENT],
    outputsWhenWired: ['audio', 'said', 'talking', 'calling', 'thinks'],
} satisfies Card;
