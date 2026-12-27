/**
 * A bend belongs to the notes that are heard while it is made, though it is
 * kept in one line for all of them (`strips.ts`). So notes that are moved,
 * copied or taken away take along what was done while they alone were heard.
 * A note that stays is never bent by it, nor loses what it has.
 */

import { roundsWritten, stripAt, STRIPS, written, type Strip } from './strips';
import type { Arrangement, ArrangementNote, AutomationPoint, MidiSource } from './types';
import type { Verb } from './verbs';

type Line = readonly AutomationPoint[];
type Span = readonly [from: number, to: number];
/** This near to its middle a strip is let go. */
const AT_REST = 0.01;
const rests = (value: number) => Math.abs(value) < AT_REST;

const spanOf = ({ tick, durTick }: ArrangementNote): Span => [tick, tick + durTick];

/** The times in which any of these notes is heard. */
function heardTimes(notes: readonly ArrangementNote[]): Span[] {
    const times: [number, number][] = [];
    for (const [from, to] of notes.map(spanOf).sort((a, b) => a[0] - b[0])) {
        const last = times.at(-1);
        if (last && from <= last[1]) last[1] = Math.max(last[1], to);
        else times.push([from, to]);
    }
    return times;
}

/** How far it is to the next of `notes` on both sides of a time; null when one is heard in it. */
function roomAround(notes: readonly ArrangementNote[], [from, to]: Span): Span | null {
    let [least, most] = [0, Number.POSITIVE_INFINITY];
    for (const [begins, ends] of notes.map(spanOf)) {
        if (begins < to && ends > from) return null;
        if (ends <= from) least = Math.max(least, ends);
        else most = Math.min(most, begins);
    }
    return [least, most];
}

/** A time with the way the strip took to where it stands at its start, and back to rest after its end. */
function withWays(line: Line, [from, to]: Span, [least, most]: Span): Span {
    const before = rests(stripAt(line, from)) ? from : line.filter(({ tick, value }) => tick <= from && rests(value)).at(-1)?.tick ?? 0;
    const after = rests(stripAt(line, to)) ? to : line.find(({ tick, value }) => tick >= to && rests(value))?.tick ?? to;
    return [Math.max(least, before), Math.min(most, after)];
}

const isStill = (line: Line, [from, to]: Span) =>
    rests(stripAt(line, from)) && rests(stripAt(line, to)) && line.every(({ tick, value }) => tick < from || tick > to || rests(value));

/** The notes of a source that are not in the hand, as they are after `verbs`. */
function staying(source: MidiSource, hand: ReadonlySet<string>, verbs: readonly Verb[]): ArrangementNote[] {
    const notes = new Map(source.notes.filter(({ id }) => !hand.has(id!)).map((note) => [note.id!, note]));
    for (const verb of verbs) {
        if (verb.kind === 'removeNote') notes.delete(verb.noteId);
        else if (verb.kind === 'editNote' && notes.has(verb.noteId)) notes.set(verb.noteId, { ...notes.get(verb.noteId)!, ...verb.patch } as ArrangementNote);
    }
    return [...notes.values()];
}

/**
 * What the lines of the sources become when `verbs` move the notes `noteIds`
 * by `by` ticks, put copies of them there, or take them away.
 */
export function bendsAlong(
    arrangement: Arrangement,
    noteIds: Iterable<string>,
    verbs: readonly Verb[],
    how: { by: number; copy?: boolean } | 'away',
    sourceIds?: Iterable<string>,
): Verb[] {
    if (how !== 'away' && !how.by) return [];
    const allSources = arrangement.sources;
    if (!allSources) return [];
    const hand = new Set(noteIds);
    if (hand.size === 0) return [];
    const candidates: MidiSource[] = [];
    if (sourceIds) {
        const seen = new Set<string>();
        for (const id of sourceIds) {
            if (seen.has(id)) continue;
            seen.add(id);
            const source = allSources[id];
            if (source?.kind === 'midi' && (source.bend || source.wheel)) candidates.push(source);
        }
    } else {
        for (const key in allSources) {
            const source = allSources[key]!;
            if (source.kind === 'midi' && (source.bend || source.wheel)) candidates.push(source);
        }
    }
    if (!candidates.length) return [];
    return candidates.flatMap((source): Verb[] => {
        const chosen = source.notes.filter(({ id }) => hand.has(id!));
        if (!chosen.length) return [];
        const others = source.notes.filter(({ id }) => !hand.has(id!));
        const copy = how !== 'away' && how.copy;
        const there = staying(source, copy ? new Set() : hand, verbs);
        let loop: Arrangement['tracks'][number]['clips'][number] | undefined;
        outer: for (let ti = 0; ti < arrangement.tracks.length; ti++) {
            const clips = arrangement.tracks[ti]!.clips;
            for (let ci = 0; ci < clips.length; ci++) {
                const clip = clips[ci]!;
                if (clip.sourceId === source.id && clip.round) {
                    loop = clip;
                    break outer;
                }
            }
        }
        const start = loop?.sourceStart ?? 0;
        const end = Math.max(...source.notes.map(({ tick, durTick }) => tick + durTick)) + 1;

        return STRIPS.flatMap((strip: Strip): Verb[] => {
            const given = source[strip];
            if (!given?.length) return [];
            // A strip that is held at the end is let go behind the last note.
            const line: Line = rests(given.at(-1)!.value) ? given : [...given, { tick: Math.max(end, given.at(-1)!.tick + 1), value: 0 }];
            const left: Span[] = [];
            const put: { from: number; to: number; at: number }[] = [];
            for (const time of heardTimes(chosen)) {
                const room = roomAround(others, time);
                if (!room) continue;
                // In a loop the end is the start again, so there the notes' own time is all they take along.
                const own = loop ? time : withWays(line, time, room);
                if (how === 'away') {
                    if (!isStill(line, own)) left.push(own);
                    continue;
                }
                const pieces = loop
                    ? roundsWritten(time[0] + how.by - start, time[1] + how.by - start, loop.round!).map(({ from, to, at }) => ({ from: time[0] + from, to: time[0] + to, at: start + at }))
                    : [{ from: time[0], to: time[1], at: time[0] + how.by }];
                const rooms = pieces.map(({ from, to, at }) => roomAround(there, [at, at + to - from]));
                if (rooms.includes(null)) continue;
                const placed = loop ? pieces : pieces.map(() => {
                    const [least, most] = rooms[0]!;
                    const from = Math.max(own[0], least - how.by);
                    return { from, to: Math.min(own[1], most - how.by), at: from + how.by };
                });
                if (isStill(line, own) && placed.every(({ from, to, at }) => isStill(line, [at, at + to - from]))) continue;
                if (!copy) left.push(own);
                put.push(...placed);
            }
            if (!left.length && !put.length) return [];
            const rested = written({ [strip]: line }, { [strip]: [{ tick: 0, value: 0 }] }, left.map(([from, to]) => ({ from: 0, to: to - from, at: from })));
            const points = written(rested, { [strip]: line }, put)[strip];
            return [{ kind: 'setSourceStrip', sourceId: source.id, strip, points }];
        });
    });
}
