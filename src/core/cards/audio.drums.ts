import type { Card } from './card';

export default {
    remark: 'older: the drums are instrument.drums or instrument.drum-machine',
    panel: { extraHeight: 188, width: 298 },
    tallAtRest: 277,
    playedByHand: true,
    // The kit is what is played: how it sounds is set when its card is open.
    folded: ['tune', 'decay', 'drive', 'level'],
} satisfies Card;
