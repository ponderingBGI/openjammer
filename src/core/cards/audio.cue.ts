import type { Card } from './card';

export default {
    name: 'Headphones',
    words: 'headphone, phones, earphones, headset, monitor mix',
    remark: 'heard only on an output of its own that the person picks on the card, never by the room, an export or a recording: wire into it the sound to check, beside where that sound goes already',
    panel: { extraHeight: 62, width: 220 },
    panelOutputs: ['peak_left', 'peak_right', 'rms_left', 'rms_right'],
    outputsWhenWired: ['peak_left', 'peak_right', 'rms_left', 'rms_right'],
} satisfies Card;
