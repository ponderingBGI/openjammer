import type { Card } from './card';

export default {
    name: 'DJ EQ',
    words: 'isolator, kill, bass kill, kill the bass, kill bass, cut the bass, bass swap, three band',
    remark: 'for a deck in a DJ set: at 0 a band is gone, so one song can make room for the bass of the next',
    panel: { extraHeight: 116, width: 258 },
    pictured: ['low', 'mid', 'high'],
} satisfies Card;
