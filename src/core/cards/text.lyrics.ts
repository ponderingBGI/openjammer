import type { Card } from './card';

export default {
    words: 'lyrics, karaoke, teleprompter, song words, lrc',
    remark: 'hands on the line that is sung now, in time with the song by itself: write lyrics="[1] first line\\n[3] second line" with the bar each starts in ([3.2] is its second beat, [0:12.5] a time in a recording), and wire line to the text of a picture.text',
    panel: { extraHeight: 190, width: 300 },
    tallAtRest: 379,
    wideAtRest: 330,
    panelDials: ['lyrics'],
    panelInputs: ['lyrics'],
    panelOutputs: ['line', 'along', 'row'],
    folded: ['position', 'per_bar', 'bpm'],
} satisfies Card;
