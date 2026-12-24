import type { Card } from './card';

export default {
    name: 'Video in',
    words: 'webcam, camera, live video, obs, resolume, touchdesigner, vj',
    panel: { extraHeight: 190, width: 256 },
    panelDials: ['from', 'live'],
    panelInputs: ['from', 'live'],
    panelOutputs: ['picture', 'said'],
    pictured: ['side'],
} satisfies Card;
