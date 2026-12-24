import type { Card } from './card';

export default {
    name: 'MIDI out',
    words: 'hardware synth, external instrument, drum machine, synthesizer, groovebox, outboard, send midi, midi output, program change',
    remark: 'plays a synthesizer or drum machine that is plugged in: name is its port, k1 to k8 turn what map says (map="k1=74" is controller 74); its sound comes back through an audio.in',
    panel: { extraHeight: 44, width: 258 },
    panelInputs: ['name', 'bend', 'wheel', 'sustain'],
    folded: ['channel', 'map', 'k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8'],
    inputsWhenWired: ['name', 'bend', 'wheel', 'sustain'],
} satisfies Card;
