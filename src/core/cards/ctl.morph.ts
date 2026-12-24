import type { Card } from './card';
import { MORPH_INPUTS, MORPH_OUTPUTS } from '../kindPorts';

export default {
    words: 'fader, two moods, scenes, scene, crossfader, snapshot, macro, transition, octatrack',
    panel: { extraHeight: 130, width: 302 },
    panelDials: ['at'],
    panelInputs: ['at', ...MORPH_INPUTS],
    panelOutputs: ['now', ...MORPH_OUTPUTS],
    folded: ['glide'],
    inputsWhenWired: MORPH_INPUTS,
    // A dial that has joined is a line on its card.
    outputsWhenWired: ['now', ...MORPH_OUTPUTS],
} satisfies Card;
