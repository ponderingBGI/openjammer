import type { Card } from './card';
import { PADS } from '../kindPorts';

export default {
    name: 'MIDI in',
    words: 'midi keyboard, controller, launchpad, connect keyboard, plug in keyboard',
    panel: { extraHeight: 300, width: 300 },
    panelInputs: ['device', 'cc', 'map', 'does'],
    panelOutputs: ['bend', 'wheel', 'sustain', 'control'],
    folded: ['channel', 'name'],
    // They play what the keys play until they have drums of their own.
    outputsWhenWired: [PADS],
} satisfies Card;
