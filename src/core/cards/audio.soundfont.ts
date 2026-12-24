import type { Card } from './card';

export default {
    name: 'SoundFont',
    words: 'sf2, general midi',
    panel: { extraHeight: 80 },
    // The picker names General MIDI's programs; a font of its own may keep presets in any bank.
    folded: ['bank', 'preset', 'pedal', 'bend', 'range', 'transpose'],
} satisfies Card;
