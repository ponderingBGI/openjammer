import type { Card } from './card';
import { ORGAN_PICTURE } from '../kindPorts';

/** One of the recorded instruments (`recorded.ts`), with an organ's picture in place of its own. */
export default {
    panel: { extraHeight: 130, width: 258 },
    panelDials: ORGAN_PICTURE,
    panelInputs: ['pedal', 'bend', 'wheel', 'transpose', ...ORGAN_PICTURE],
    pictured: ORGAN_PICTURE,
} satisfies Card;
