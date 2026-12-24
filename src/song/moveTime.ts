/**
 * A stretch of the song carried to another place, or put there once more: a
 * verse behind the chorus, with all that sounds in it. The song is taken as
 * pieces of time in a new order. Clips are cut where a piece ends, a line has
 * in each piece the values it had there, and so do the tempos and meters; marks and
 * sections go along.
 */

import { evaluateAutomation } from './automation';
import { isKeptFree } from '../core/keptFree';
import { partOf } from './rounds';
import { sectionSpans } from './sections';
import { freshClipIds, markShift, type Piece } from './shiftTime';
import { moveMeters, moveTempos, tempoAt } from './tempoMap';
import { arrangementLengthTicks } from './time';
import type { Arrangement, ArrangementClip, AutomationLane, AutomationPoint, Location } from './types';

export interface MoveTime {
    fromTick: number;
    toTick: number;
    /** Where it goes, in the song as it is: between two ticks, and never inside of itself. */
    atTick: number;
    /** What is there stays, and this is put in once more. */
    copy?: boolean;
}

/** The song in its new order, one piece after another. */
function piecesOf({ fromTick: from, toTick: to, atTick: at, copy }: MoveTime): Piece[] {
    const order: [from: number, to: number, again?: true][] = copy
        ? [[0, at], [from, to, true], [at, Infinity]]
        : at <= from ? [[0, at], [from, to], [at, from], [to, Infinity]] : [[0, from], [to, at], [from, to], [at, Infinity]];
    let next = 0;
    return order.filter(([start, end]) => end > start).map(([start, end, again]) => {
        const piece = { from: start, to: end, at: next, ...(again && { again }) };
        next += end - start;
        return piece;
    });
}

export function moveTime(arr: Arrangement, move: MoveTime, trackIds: ReadonlySet<string>, moveLocations: boolean): Arrangement {
    const { fromTick: from, toTick: to, atTick: at, copy } = move;
    if (!copy && at >= from && at <= to) return arr;
    const pieces = piecesOf(move);
    const newId = freshClipIds(arr);
    const next: Arrangement = {
        ...arr,
        tracks: arr.tracks.map((track) => (!track.id || !trackIds.has(track.id) ? track : {
            ...track,
            clips: track.clips.flatMap((clip) => piecesOfClip(arr, clip, pieces, newId)).sort((a, b) => a.startTick - b.startTick),
            ...(track.automation && { automation: track.automation.map((lane) => ({ ...lane, points: pointsIn(lane, pieces) })) }),
        })),
    };
    if (moveLocations && arr.tempos) {
        const tempos = moveTempos(arr, pieces);
        if (tempos) next.tempos = tempos;
        else delete next.tempos;
        next.tempoBpm = tempos?.[0]!.bpm ?? tempoAt(arr, pieces[0]!.from);
    }
    if (moveLocations && arr.meters) {
        const meters = moveMeters(arr, pieces);
        if (meters) next.meters = meters;
        else delete next.meters;
        const { beats, unit } = meters?.[0] ?? arr.meters.filter(({ tick }) => tick <= pieces[0]!.from).at(-1)!;
        next.timeSignature = [beats, unit];
    }
    if (moveLocations && arr.locations) next.locations = locationsIn(arr, arr.locations, pieces, arrangementLengthTicks(next));
    return markShift(next, copy ? { at, by: to - from } : { pieces });
}

function piecesOfClip(arr: Arrangement, clip: ArrangementClip, pieces: readonly Piece[], newId: (id: string | undefined) => string): ArrangementClip[] {
    const end = clip.startTick + clip.lengthTick;
    return pieces.flatMap((piece) => {
        const [from, to] = [Math.max(clip.startTick, piece.from), Math.min(end, piece.to)];
        if (to <= from) return [];
        const part = from === clip.startTick && to === end ? clip : partOf(arr, clip, from, to);
        // The part it begins with goes on under its name.
        return [{ ...part, startTick: from - piece.from + piece.at, ...((piece.again || from > clip.startTick) && { id: newId(clip.id) }) }];
    });
}

function pointsIn(lane: AutomationLane, pieces: readonly Piece[]): AutomationPoint[] {
    if (!lane.points.length) return lane.points;
    const slopes = lane.interp === 'Linear';
    const value = (tick: number) => evaluateAutomation(lane.points, tick, lane.interp)!;
    const seams = new Set<AutomationPoint>();
    const points: AutomationPoint[] = [];
    const seam = (tick: number, held: number) => {
        const point = { tick, value: held };
        seams.add(point);
        points.push(point);
    };
    pieces.forEach((piece, index) => {
        const inside = lane.points.filter(({ tick }) => tick >= piece.from && tick < piece.to).map((point) => ({ ...point, tick: point.tick - piece.from + piece.at }));
        const before = pieces[index - 1];
        // From one piece to the next the value goes in one step.
        if (before && slopes && (points.at(-1)?.tick ?? -1) < piece.at - 1) seam(piece.at - 1, value(before.to));
        if (inside[0]?.tick !== piece.at) seam(piece.at, value(piece.from));
        points.push(...inside);
    });
    // One that lies on a flat stretch says nothing.
    return points.filter((point, index) => {
        const [before, after] = [points[index - 1], points[index + 1]];
        if (!seams.has(point) || (!before && !after)) return true;
        const held = before?.value === point.value;
        return !(before ? held && (!slopes || !after || after.value === point.value) : after!.value === point.value);
    });
}

function locationsIn(arr: Arrangement, locations: readonly Location[], pieces: readonly Piece[], songEnd: number): Location[] {
    const own = pieces.filter((piece) => !piece.again);
    const there = (tick: number) => own.find((piece) => tick >= piece.from && tick < piece.to)!;
    /** Where the end of a stretch lies: with what sounds just before it. */
    const endThere = (tick: number) => own.find((piece) => tick > piece.from && tick <= piece.to)!;
    const placed = (location: Location): Location => {
        if (location.locked) return location;
        const { startTick, endTick } = location;
        const piece = there(startTick);
        const start = startTick - piece.from + piece.at;
        if (endTick === undefined) return start === startTick ? location : { ...location, startTick: start };
        if (endTick <= startTick) return location;
        const last = endThere(endTick);
        const end = endTick - last.from + last.at;
        // A loop round what is taken apart stays in its place.
        if (end <= start || (start === startTick && end === endTick)) return location;
        return { ...location, startTick: start, endTick: end };
    };
    const all = locations.map((was) => ({ was, now: placed(was) }));
    const ids = new Set(locations.map(({ id }) => id));
    for (const piece of pieces) if (piece.again) for (const was of locations) {
        const { id, kind, startTick, endTick } = was;
        if ((kind !== 'section' && kind !== 'mark') || startTick < piece.from || startTick >= piece.to) continue;
        let copy = `${id}.copy`;
        for (let n = 2; ids.has(copy) || isKeptFree(copy); n++) copy = `${id}.copy#${n}`;
        ids.add(copy);
        const shift = piece.at - piece.from;
        all.push({ was, now: { ...was, id: copy, startTick: startTick + shift, ...(endTick !== undefined && { endTick: Math.min(endTick, piece.to) + shift }) } });
    }
    // A section that went on to the next one is as long as it was, whatever stands behind it now.
    const ends = new Map(sectionSpans(locations, arrangementLengthTicks(arr)).map((span) => [span.location, span.toTick]));
    const endsNow = new Map(sectionSpans(all.map(({ now }) => now), songEnd).map((span) => [span.location, span.toTick]));
    return all.map(({ was, now }) => {
        if (now.kind !== 'section' || now.endTick !== undefined || now.locked) return now;
        const end = now.startTick + ends.get(was)! - was.startTick;
        return endsNow.get(now)! > end ? { ...now, endTick: end } : now;
    });
}
