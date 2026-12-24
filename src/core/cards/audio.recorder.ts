import type { Card } from './card';

export default {
    words: 'recording, tape',
    remark: 'leave its audio unwired to record the whole mix: it then hears all that goes into the speaker, also what is wired there later; a wire is for recording one thing alone',
    panel: { extraHeight: 190, width: 220 },
    panelInputs: ['gate', 'start', 'stop'],
    panelOutputs: ['take', 'recording', 'length'],
    // At 0 it records until it is stopped.
    folded: ['seconds'],
    // Record and Stop fire start and stop; the gate is there to be wired.
    inputsWhenWired: ['start', 'stop', 'gate'],
} satisfies Card;
