import type { Card } from './card';

const rows = (port: string) => Array.from({ length: 8 }, (_, i) => `${port}${i + 1}`);
/** The transport, followed with no wire. */
const CLOCK = ['clock', 'tempo', 'beats', 'bar', 'counting'];

export default {
    words: 'dj mixer, dj, crossfader, transition, blend, mix songs, next song, sync, beat match, beatmatch, beatmatching, match the beats',
    panel: { extraHeight: 190, width: 384 },
    tallAtRest: 234,
    panelDials: [...rows('in'), ...rows('go')],
    panelInputs: [...rows('in'), ...rows('go'), ...rows('level'), 'go', 'cut', 'bars', 'first'],
    panelOutputs: ['front', 'coming', 'progress', 'waiting'],
    folded: ['start'],
    socketOnly: CLOCK,
    // The strips have what each row is for.
    inputsWhenWired: ['go', 'cut', 'bars', 'first', ...rows('level'), ...CLOCK],
    // The strips show them.
    outputsWhenWired: ['front', 'coming', 'progress', 'waiting', 'arrived'],
} satisfies Card;
