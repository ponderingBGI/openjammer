/** The song that gets quieter up to its end, as a mix is let go: a line on the level of each track. */

import { evaluateAutomation, TRACK_GAIN_MIN_DB, trackOutputParams } from './automation';
import { groupsOf } from './groups';
import { arrangementLengthTicks, barOf, barToTick, timebase } from './time';
import type { Arrangement, ArrangementTrack } from './types';
import type { Verb } from './verbs';

/** Over how many bars it goes, or over half of a song shorter than two of them. */
const BARS = 4;
/** How much quieter how far on its way: about evenly to the ear's eye on the level, and gone at the end. */
const WAY = [[0, 0], [0.5, -6], [0.75, -12], [0.9, -20]] as const;

const nameOf = (track: ArrangementTrack) => track.id ?? track.ref;

/**
 * The verbs that fade the song out. A track in a group goes with its group, a shared
 * effect with what is sent to it, and a track nothing lies on keeps its level: somebody
 * may play on it. Once more is the same song.
 */
export function fadedOut(song: Arrangement, mint: (prefix: string) => string): Verb[] {
    const tb = timebase(song);
    const end = arrangementLengthTicks(song);
    const last = barOf(tb, end);
    const from = barToTick(tb, Math.max(last - BARS, Math.ceil(last / 2)));
    const heard = new Set(song.tracks.filter(({ clips }) => clips.length).flatMap((track) => [nameOf(track), ...groupsOf(song.tracks, nameOf(track))]));
    return song.tracks.filter((track) => heard.has(nameOf(track)) && !track.aside && !track.into && !track.shared).flatMap((track): Verb[] => {
        const { ref, id: param, default: level } = trackOutputParams(track)[0]!;
        const lanes = track.automation ?? [];
        const lane = lanes.find((one) => one.ref === ref && one.param === param);
        const off = (lane?.state ?? 'Play') === 'Off';
        const line = off ? [] : (lane?.points ?? []);
        const own = evaluateAutomation(line, from, lane?.interp) ?? track.gainDb ?? level;
        const fade = [...WAY.map(([way, less]) => ({ tick: Math.round(from + way * (end - from)), value: Math.max(TRACK_GAIN_MIN_DB, own + less) })), { tick: end, value: TRACK_GAIN_MIN_DB }];
        if (!lane?.id) return [{ kind: 'addAutomationLane', trackId: nameOf(track), index: lanes.length, lane: { id: mint('lane'), ref, param, points: fade, interp: 'Linear' } }];
        const glides = lane.interp === 'Linear';
        // A line that went in steps holds each of them up to the next.
        const before = line.filter(({ tick }) => tick < from).flatMap((point, index) =>
            (glides || !index ? [point] : [{ tick: point.tick - 1, value: line[index - 1]!.value }, point]));
        const held = glides || !before.length ? [] : [{ tick: from - 1, value: own }];
        return [
            ...(off ? [{ kind: 'setAutomationLaneState', laneId: lane.id, state: 'Play' } as const] : []),
            ...(glides ? [] : [{ kind: 'setAutomationLaneInterp', laneId: lane.id, interp: 'Linear' } as const]),
            { kind: 'setAutomationRange', laneId: lane.id, fromTick: 0, toTick: end, points: [...before, ...held, ...fade] },
        ];
    });
}
