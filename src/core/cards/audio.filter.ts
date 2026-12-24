import type { Card } from './card';

export default {
    words: 'wah, band pass, tone',
    ready: {
        'Low cut': { words: 'cut the lows, cut lows, high pass, highpass, hpf, rumble, remove rumble', sets: { mode: 1, cutoff: 100 } },
        'High cut': { words: 'cut the highs, cut highs, hiss, remove hiss, muffled', sets: { mode: 0, cutoff: 5000 } },
        Telephone: { words: 'telephone voice, phone voice, radio, radio voice, old radio, megaphone, walkie talkie', sets: { mode: 2, cutoff: 1400, resonance: 1 } },
    },
    panel: { extraHeight: 160, width: 258 },
    folded: ['mode'],
    pictured: ['cutoff', 'resonance'],
} satisfies Card;
