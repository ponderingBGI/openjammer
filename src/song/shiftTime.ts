/**
 * Room in the middle of a song, or time taken out of it. All that lies behind
 * goes along: clips, the lines of dials and levels, marks, sections and the
 * loop. A clip that is cut goes on behind the room where it was, a line keeps
 * its value across it, and at a fold it has the value of either side.
 */

import { evaluateAutomation } from './automation';
import { partOf } from './rounds';
import { shiftMeters, shiftTempos, tempoAt } from './tempoMap';
import { isKeptFree } from '../core/keptFree';
import type { Arrangement, ArrangementClip, AutomationLane, AutomationPoint, Location } from './types';

/** Time that came in at `at`, or went from there on where `by` is less than none. */
export interface Shift {
    at: number;
    by: number;
}

/** A piece of the song and where it begins now. */
export interface Piece {
    from: number;
    to: number;
    at: number;
    /** It is there once more: what was heard in it stays with the other. */
    again?: boolean;
}

/** What became of the times in a song. */
export type Moved = Shift | { pieces: Piece[] };

/** The way back. */
export const undone = (moved: Moved): Moved => ('pieces' in moved
    ? { pieces: moved.pieces.map(({ from, to, at }) => ({ from: at, to: at + to - from, at: from })) }
    : { at: moved.at, by: -moved.by });

/** The songs that came of one, for as long as someone holds them. */
const shifts = new WeakMap<Arrangement, Moved>();
export function markShift(song: Arrangement, shift: Moved): Arrangement {
    shifts.set(song, shift);
    return song;
}

export const movedIn = (song: Arrangement): Moved | undefined => shifts.get(song);

/** Where what was heard at `tick` lies in `song`, when time was put into it, taken out or carried elsewhere to make it. */
export function goneTo(song: Arrangement, tick: number): number {
    const shift = shifts.get(song);
    if (shift && 'pieces' in shift) {
        const piece = shift.pieces.find(({ from, to }) => tick >= from && tick < to);
        return piece ? tick - piece.from + piece.at : tick;
    }
    if (!shift || tick <= shift.at) return tick;
    return Math.max(shift.at, tick + shift.by);
}

/** Names for clips that came of cutting one, each used once. */
export function freshClipIds(arr: Arrangement): (id: string | undefined) => string {
    const clipIds = new Set(arr.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
    return (id) => {
        let next = `${id}.split`;
        for (let n = 2; clipIds.has(next) || isKeptFree(next); n++) next = `${id}.split#${n}`;
        clipIds.add(next);
        return next;
    };
}

/** `by` ticks of room at `at`; fewer than none take out as many from there on. */
export function shiftTime(arr: Arrangement, at: number, by: number, trackIds: ReadonlySet<string>, moveLocations: boolean): Arrangement {
    /** From here on it is moved. What lies between goes. */
    const behind = at + Math.max(0, -by);
    const newId = freshClipIds(arr);

    const tracks = arr.tracks.map((track) => {
        if (!track.id || !trackIds.has(track.id)) return track;
        const clips = track.clips.flatMap((clip): ArrangementClip[] => {
            const end = clip.startTick + clip.lengthTick;
            if (clip.startTick >= behind) return [{ ...clip, startTick: clip.startTick + by }];
            if (end <= at) return [clip];
            const ahead = clip.startTick < at ? [partOf(arr, clip, clip.startTick, at)] : [];
            if (end <= behind) return ahead;
            const rest = partOf(arr, clip, behind, end);
            return [...ahead, { ...rest, startTick: behind + by, ...(ahead.length && { id: newId(clip.id) }) }];
        }).sort((a, b) => a.startTick - b.startTick);
        return { ...track, clips, ...(track.automation && { automation: track.automation.map((lane) => shiftLane(lane, at, behind, by)) }) };
    });
    const next: Arrangement = { ...arr, tracks };
    if (moveLocations && arr.tempos) {
        const tempos = shiftTempos(arr, at, behind, by);
        if (tempos) next.tempos = tempos;
        else delete next.tempos;
        next.tempoBpm = tempos?.[0]!.bpm ?? tempoAt(arr, at ? 0 : behind);
    }
    if (moveLocations && arr.meters) {
        const meters = shiftMeters(arr, at, behind, by);
        if (meters) next.meters = meters;
        else delete next.meters;
        const { beats, unit } = meters?.[0] ?? arr.meters.filter(({ tick }) => tick <= (at ? 0 : behind)).at(-1)!;
        next.timeSignature = [beats, unit];
    }
    if (moveLocations && arr.locations) {
        const goesOn = sectionAcross(arr.locations, at, behind);
        next.locations = arr.locations.flatMap((location) => (location === goesOn ? [{ ...location, startTick: at }] : shiftLocation(location, at, behind, by)));
    }
    return markShift(next, { at, by });
}

function shiftLane(lane: AutomationLane, at: number, behind: number, by: number): AutomationLane {
    const ahead = lane.points.filter(({ tick }) => tick < at);
    const after = lane.points.filter(({ tick }) => tick >= behind).map((point) => ({ ...point, tick: point.tick + by }));
    // All of it lies on one side.
    if (ahead.length === lane.points.length) return lane;
    if (after.length === lane.points.length && at === behind && !ahead.length) return { ...lane, points: after };
    const value = (tick: number) => evaluateAutomation(lane.points, tick, lane.interp)!;
    const slopes = lane.interp === 'Linear';
    const [before, there] = [value(at), value(behind)];
    const last = ahead.at(-1);
    const seam: AutomationPoint[] = [];
    const put = (tick: number, held: number) => { if (seam.at(-1)?.tick !== tick) seam.push({ tick, value: held }); };
    if (at === behind) {
        // The room holds the value the line has at its edge.
        if (slopes) put(at, before);
        if (slopes && after[0]?.tick !== at + by) put(at + by, before);
    } else {
        // It goes from the one side to the other in one step.
        if (slopes && at > 0 && before !== there && last?.tick !== at - 1) put(at - 1, before);
        if (after[0]?.tick !== at && (slopes || last?.value !== there)) put(at, there);
    }
    return { ...lane, points: [...ahead, ...seam, ...after] };
}

/** The section that begins in what is taken out and goes on behind it, to the next one: what is left of it begins at the fold. */
function sectionAcross(locations: readonly Location[], at: number, behind: number): Location | undefined {
    const open = locations.filter(({ kind, endTick, locked }) => kind === 'section' && endTick === undefined && !locked).sort((a, b) => a.startTick - b.startTick);
    return open.some(({ startTick }) => startTick === behind) ? undefined : open.filter(({ startTick }) => startTick >= at && startTick < behind).at(-1);
}

/** A mark in what is taken out goes with it, and so does a stretch that lies in it as a whole. */
function shiftLocation(location: Location, at: number, behind: number, by: number): Location[] {
    if (location.locked) return [location];
    const { startTick, endTick } = location;
    if (startTick >= behind) return [{ ...location, startTick: startTick + by, ...(endTick !== undefined && { endTick: endTick + by }) }];
    // Room at the very end of a stretch is behind it.
    const end = endTick === undefined || endTick <= at ? endTick : endTick > behind ? endTick + by : at;
    if (startTick < at) return end === endTick ? [location] : [{ ...location, endTick: end }];
    return end !== undefined && end > at ? [{ ...location, startTick: at, endTick: end }] : location.kind === 'songRange' ? [location] : [];
}
