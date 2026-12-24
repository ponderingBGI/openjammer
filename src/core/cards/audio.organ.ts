import type { Card } from './card';
import { ORGAN_PICTURE } from '../kindPorts';

export default {
    name: 'Drawbar organ',
    words: 'drawbars, tonewheel',
    panel: { extraHeight: 130, width: 258 },
    panelDials: ORGAN_PICTURE,
    panelInputs: ['pedal', 'bend', 'transpose', ...ORGAN_PICTURE],
    folded: ['tone', 'click', 'percussion', 'vibrato', 'drive', 'rotary', 'level'],
    pictured: ORGAN_PICTURE,
} satisfies Card;
