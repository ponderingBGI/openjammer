/** What words do to the meter along a song. The song keeps it as `meters` (`types.ts`). */

import { shiftSong } from './editingActions';
import { barStart, beatTicks, meterAt, timebase } from './time';
import type { Arrangement, SongMeter } from './types';
import type { Verb } from './verbs';

type Meter = readonly [beats: number, unit: number];

const changes = (song: Arrangement): SongMeter[] => {
    const [beats, unit] = song.timeSignature ?? [4, 4];
    return song.meters ?? [{ tick: 0, beats, unit }];
};

/** The song in that meter from the bar at `tick` on, up to where it changes next. What is in it stays where it is. */
export function meterFrom(song: Arrangement, tick: number, [beats, unit]: Meter): Verb {
    const at = barStart(timebase(song), tick);
    return { kind: 'setMeters', meters: [...changes(song).filter((meter) => meter.tick < at), { tick: at, beats, unit }, ...changes(song).filter((meter) => meter.tick > at)] };
}

/** The bar at `tick` in that meter, and the song as it was behind it: it comes up, or makes room, so that its bars stay bars. */
export function oneBar(song: Arrangement, tick: number, [beats, unit]: Meter): Verb[] {
    const tb = timebase(song);
    const at = barStart(tb, tick);
    const was = meterAt(tb, at);
    const end = at + was.ticksPerBar;
    const long = beats * beatTicks(tb.ppq, unit);
    const by = long - was.ticksPerBar;
    const moved = by ? shiftSong(song, by < 0 ? at + long : end, by) : [];
    const behind = changes(song).filter((meter) => meter.tick > at).map((meter) => ({ ...meter, tick: meter.tick + by }));
    // Behind it the song goes on in the meter it had there.
    if (behind[0]?.tick !== at + long) behind.unshift({ tick: at + long, beats: was.beatsPerBar, unit: was.unit });
    return [...moved, { kind: 'setMeters', meters: [...changes(song).filter((meter) => meter.tick < at), { tick: at, beats, unit }, ...behind] }];
}

/** The song in that meter all through. */
export const oneMeter = ([beats, unit]: Meter): Verb => ({ kind: 'setMeters', meters: [{ tick: 0, beats, unit }] });
