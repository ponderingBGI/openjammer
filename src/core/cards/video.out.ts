import type { Card } from './card';

export default {
    name: 'Video out',
    words: 'live video, screen share, obs, resolume, touchdesigner, vj, stream',
    remark: 'hands a picture on to other programs, such as OBS or Resolume; to show one here use picture.out',
    panel: { extraHeight: 150, width: 256 },
    panelDials: ['picture', 'name'],
    panelInputs: ['picture', 'name'],
    panelOutputs: ['seen', 'said'],
} satisfies Card;
