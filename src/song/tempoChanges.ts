/** What hands and words do to the tempo along a song. The song keeps it as `tempos` (`types.ts`). */

import { arrangementLengthTicks, timebase } from './time';
import { tempoAt } from './tempoMap';
import type { Arrangement, SongTempo } from './types';
import type { Verb } from './verbs';

/** How slow the end gets, and over how many bars. */
const ENDS = { share: 0.7, bars: 2 };

const changes = (song: Arrangement): SongTempo[] => song.tempos ?? [{ tick: 0, bpm: song.tempoBpm }];
/** The changes up to `tick`, so that whatever begins there leaves them as they were. */
const before = (song: Arrangement, tick: number): SongTempo[] => {
    const ahead = changes(song).filter((point) => point.tick < tick);
    // A glide that goes across comes as far as it had there.
    return ahead.at(-1)?.glide ? [...ahead, { tick: tick - 1, bpm: tempoAt(song, tick) }] : ahead;
};

/** The song at `bpm` from `tick` on, up to where it changes next. */
export const tempoFrom = (song: Arrangement, tick: number, bpm: number): Verb =>
    ({ kind: 'setTempos', tempos: [...before(song, tick), { tick, bpm }, ...changes(song).filter((point) => point.tick > tick)] });

/** The song that slows down over its last bars. Once more is the same song. */
export function slowedAtEnd(song: Arrangement): Verb | null {
    const { ticksPerBar } = timebase(song);
    const end = Math.ceil(arrangementLengthTicks(song) / ticksPerBar) * ticksPerBar;
    if (!end) return null;
    const from = Math.max(0, end - ENDS.bars * ticksPerBar);
    const bpm = tempoAt(song, from);
    return { kind: 'setTempos', tempos: [...before(song, from), { tick: from, bpm, glide: true }, { tick: end, bpm: Math.round(bpm * ENDS.share) }] };
}

/** The song at the tempo it begins at, all through. */
export const steady = (song: Arrangement): Verb => ({ kind: 'setTempos', tempos: [{ tick: 0, bpm: song.tempoBpm }] });

/** Tempos that go straight from each to the next, as a line of automation does. Two at one place are a jump. */
export function tempoLine(points: readonly { tick: number; bpm: number }[]): SongTempo[] {
    const sorted = [...points].sort((a, b) => a.tick - b.tick);
    return sorted.map(({ tick, bpm }, index) => {
        const next = sorted[index + 1];
        // The first of a jump holds up to the tick before it.
        return next?.tick === tick ? { tick: Math.max(0, tick - 1), bpm } : { tick, bpm, ...(next && next.bpm !== bpm ? { glide: true } : {}) };
    });
}

/** The points of `tempoLine` that say the song's tempos. */
export function linePoints(tempos: readonly SongTempo[]): { tick: number; bpm: number }[] {
    return tempos.flatMap(({ tick, bpm, glide }, index) => {
        const next = tempos[index + 1];
        const held = next && !glide && next.bpm !== bpm ? [{ tick: next.tick, bpm }] : [];
        return next && !glide && next.tick === tick + 1 ? held : [{ tick, bpm }, ...held];
    });
}
