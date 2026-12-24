import { PICTURE_HEIGHT, type Card } from './card';

export default {
    name: 'Synth keys',
    remark: 'older: an instrument.* sounds better',
    panel: { extraHeight: PICTURE_HEIGHT, width: 258 },
    panelInputs: ['family'],
    folded: ['transpose', 'pedal', 'bend', 'range'],
    pictured: ['attack', 'decay', 'sustain', 'release', 'level'],
    // The picker sets the family.
    inputsWhenWired: ['family'],
} satisfies Card;
