import type { Card } from './card';
import { STEP_INPUTS, STEPS_CLOCK } from '../kindPorts';

export default {
    words: 'sequencer, step sequencer, pattern, melody, beat, beat maker, make a beat, swing, groove, shuffle',
    panel: { extraHeight: 190, width: 302 },
    panelDials: STEP_INPUTS,
    panelInputs: [...STEP_INPUTS, ...STEPS_CLOCK],
    panelOutputs: ['at'],
    folded: ['step', 'velocity', 'beats', 'swing'],
    pictured: ['length'],
    // It follows the song with no wire.
    inputsWhenWired: STEPS_CLOCK,
} satisfies Card;
