/**
 * What is wrong with the music an edit wrote, for an agent that does not hear
 * it: a bar with too many beats, two tracks a semitone apart, a key its
 * instrument does not have, a line that runs on into the next section. It is
 * said and not refused, for it may be meant, and of what is right nothing is.
 */

import { arrangementLengthTicks, barOf, barToTick, meterAt, timebase, type Timebase } from '../../song/time';
import { heardOf, roundsOf } from '../../song/rounds';
import { sectionSpans } from '../../song/sections';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack } from '../../song/types';

/** What the notes are played on. */
export interface Played {
    /** Whether its keys are pitches, and not drums or the pieces of a sample. */
    pitched: (track: ArrangementTrack) => boolean;
    /** What it is called, and its lowest and highest key, where that is known. */
    reach: (track: ArrangementTrack) => { name: string; low: number; high: number } | undefined;
    /** How a key and a track are called in a line. */
    keyName: (key: number) => string;
    called: (track: ArrangementTrack) => string;
}

/** A line of notes as it lies in the song. */
export interface Written {
    track: string;
    start: number;
    end: number;
}

/** So many things are said of one edit, and so many bars of one thing. */
const MOST_SAID = 6;
const MOST_BARS = 4;
/** What a hand plays a beat long is a little shorter. */
const NEARLY = 0.9;
/** Semitone intervals (close or an octave on) that rub: a seventh the other way round is a chord. */
const RUB_OFFSETS = [-13, -1, 1, 13] as const;

const short = (value: number) => String(Math.round(value * 100) / 100);
const inBars = (bars: readonly number[]) => (bars.length === 1 ? `Bar ${bars[0]}` : `Bars ${bars.slice(0, MOST_BARS).join(', ')}${bars.length > MOST_BARS ? ` and ${bars.length - MOST_BARS} more` : ''}`);

/** The bars each track was written in: a line that means other bars than it says is seen at once. */
export function whereWritten(tb: Timebase, written: readonly Written[]): string[] {
    const spans = new Map<string, { from: number; to: number }[]>();
    for (const { track, start, end } of [...written].sort((a, b) => a.start - b.start)) {
        const those = spans.get(track) ?? [];
        const [from, to] = [barOf(tb, start), barOf(tb, Math.max(start, end - 1))];
        const last = those.at(-1);
        if (last && from <= last.to + 1) last.to = Math.max(last.to, to);
        else those.push({ from, to });
        spans.set(track, those);
    }
    return spans.size ? [`Written: ${[...spans].map(([track, those]) => `${track} in ${those.length === 1 && those[0]!.from === those[0]!.to ? 'bar' : 'bars'} ${those.map(({ from, to }) => (from === to ? from : `${from} to ${to}`)).join(', ')}`).join('; ')}.`] : [];
}

/** The bars of a line that its `|` make longer or shorter than the meter. `lines` are before which notes they stand, and `starts` where each of those begins, in beats, and the last ends. */
export function unevenBars(tb: Timebase, track: string, op: { bar: number; beat: number; times: number; lines?: readonly number[] }, starts: readonly number[]): string[] {
    if (!op.lines) return [];
    const beats = starts.at(-1)!;
    const { ticksPerBeat } = meterAt(tb, barToTick(tb, op.bar));
    const long = (bar: number) => (barToTick(tb, bar + 1) - barToTick(tb, bar)) / ticksPerBeat;
    const wrong: string[] = [];
    let [from, bar] = [1 - op.beat, op.bar];
    for (const line of [...op.lines.map((at) => starts[at]!), beats]) {
        const has = line - from;
        // A note that is held over a bar line leaves none between the bars, so two may stand as one.
        let [wants, bars] = [long(bar), 1];
        while (has > wants + 0.01) wants += long(bar + bars++);
        // Two in a row, and one at either end, stand around the music. What comes behind the last may be the start of a bar, unless it comes again.
        if (line <= Math.max(0, from)) continue;
        const open = line === beats && op.times === 1;
        const fits = has > wants - 0.01 || (open && bars === 1);
        if (!fits) wrong.push(`bar ${bar} has ${short(has)} beats`);
        from = line;
        bar += fits ? bars : 1;
    }
    return wrong.length ? [`${track}: ${wrong.slice(0, MOST_BARS).join(', ')}, and the meter ${short(long(op.bar))}.`] : [];
}

interface Sounding {
    track: ArrangementTrack;
    tick: number;
    end: number;
    pitch: number;
    /** It was not there before the edit. */
    fresh: boolean;
}

interface ActiveMidiClip {
    track: ArrangementTrack;
    clip: ArrangementClip;
    notes: readonly ArrangementNote[];
    source: NonNullable<Arrangement['sources']>[string];
}

const trackKeyOf = (track: ArrangementTrack) => track.id ?? track.ref;
const signKey = (trackKey: string, tick: number, end: number, pitch: number) => `${trackKey} ${tick} ${end} ${pitch}`;

function forEachHeardNote(clip: ArrangementClip, notes: readonly ArrangementNote[], visit: (tick: number, end: number, pitch: number) => void): void {
    const rounds = roundsOf(clip);
    for (const note of notes) {
        for (const h of heardOf(note, clip, rounds)) {
            if (h.tick === note.tick + h.shift) visit(h.tick, h.endTick, note.pitch);
        }
    }
}

function activeMidiClipsByTrack(song: Arrangement): Map<string, ActiveMidiClip[]> {
    const byTrack = new Map<string, ActiveMidiClip[]>();
    for (const track of song.tracks) {
        const key = trackKeyOf(track);
        for (const clip of track.clips) {
            if (!clip.id || clip.mute) continue;
            const source = song.sources?.[clip.sourceId];
            if (source?.kind !== 'midi' || !source.notes.length) continue;
            let list = byTrack.get(key);
            if (!list) {
                list = [];
                byTrack.set(key, list);
            }
            list.push({ track, clip, notes: source.notes, source });
        }
    }
    return byTrack;
}

function clipsUnchanged(before: readonly ActiveMidiClip[] | undefined, after: readonly ActiveMidiClip[]): boolean {
    if (!before || before.length !== after.length) return false;
    for (let i = 0; i < after.length; i++) {
        const a = after[i]!;
        const b = before[i]!;
        if (
            a.clip.id !== b.clip.id
            || a.clip.startTick !== b.clip.startTick
            || a.clip.lengthTick !== b.clip.lengthTick
            || a.clip.sourceId !== b.clip.sourceId
            || a.clip.sourceStart !== b.clip.sourceStart
            || a.clip.round !== b.clip.round
            || a.clip.into !== b.clip.into
            || a.source !== b.source
        ) return false;
    }
    return true;
}

function mergeWindows(notes: readonly Sounding[]): Array<[number, number]> {
    const spans = notes.map(({ tick, end }): [number, number] => [tick, end]).sort((a, b) => a[0] - b[0]);
    const merged: Array<[number, number]> = [];
    for (const [start, end] of spans) {
        const last = merged.at(-1);
        if (last && start <= last[1]) {
            if (end > last[1]) last[1] = end;
        } else {
            merged.push([start, end]);
        }
    }
    return merged;
}

function overlapsWindows(windows: readonly [number, number][], tick: number, end: number): boolean {
    let lo = 0;
    let hi = windows.length - 1;
    while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const [wStart, wEnd] = windows[mid]!;
        if (end <= wStart) hi = mid - 1;
        else if (tick >= wEnd) lo = mid + 1;
        else return true;
    }
    return false;
}

/** What is wrong with what an edit put into the song, of what was there only where the new goes against it. */
export function whatIsWrong(before: Arrangement, after: Arrangement, written: readonly Written[], played: Played): string[] {
    const tb = timebase(after);
    if (before.tracks === after.tracks && before.sources === after.sources) {
        const said = runningOn(after, tb, written);
        return said.length > MOST_SAID ? [...said.slice(0, MOST_SAID), `And ${said.length - MOST_SAID} more like these.`] : said;
    }

    // Fast check: when before/after share track objects at the same index and their clip sources are unchanged,
    // we only need to diff tracks that actually changed (preserving exact behavior when track keys duplicate).
    const sameTrackCount = before.tracks.length === after.tracks.length;
    const keyCounts = new Map<string, number>();
    if (sameTrackCount) {
        for (const t of after.tracks) {
            const k = trackKeyOf(t);
            keyCounts.set(k, (keyCounts.get(k) ?? 0) + 1);
        }
    }
    const trackSame = (bTrack: ArrangementTrack, aTrack: ArrangementTrack): boolean => {
        if (bTrack !== aTrack) return false;
        if (before.sources === after.sources) return true;
        for (const clip of aTrack.clips) {
            if (!clip.id || clip.mute) continue;
            if (before.sources?.[clip.sourceId] !== after.sources?.[clip.sourceId]) return false;
        }
        return true;
    };

    const beforeSignsByTrack = new Map<string, Set<string>>();
    const fresh: Sounding[] = [];

    if (sameTrackCount) {
        let fastEligible = true;
        for (let i = 0; i < after.tracks.length; i++) {
            const key = trackKeyOf(after.tracks[i]!);
            if (keyCounts.get(key) !== 1 || trackKeyOf(before.tracks[i]!) !== key) {
                fastEligible = false;
                break;
            }
        }
        if (fastEligible) {
            for (let i = 0; i < after.tracks.length; i++) {
                const aTrack = after.tracks[i]!;
                const bTrack = before.tracks[i]!;
                if (trackSame(bTrack, aTrack)) continue;
                const key = trackKeyOf(aTrack);
                const beforeSigns = new Set<string>();
                for (const clip of bTrack.clips) {
                    if (!clip.id || clip.mute) continue;
                    const source = before.sources?.[clip.sourceId];
                    if (source?.kind !== 'midi' || !source.notes.length) continue;
                    forEachHeardNote(clip, source.notes, (tick, end, pitch) => {
                        beforeSigns.add(signKey(key, tick, end, pitch));
                    });
                }
                beforeSignsByTrack.set(key, beforeSigns);
                for (const clip of aTrack.clips) {
                    if (!clip.id || clip.mute) continue;
                    const source = after.sources?.[clip.sourceId];
                    if (source?.kind !== 'midi' || !source.notes.length) continue;
                    forEachHeardNote(clip, source.notes, (tick, end, pitch) => {
                        if (!beforeSigns.has(signKey(key, tick, end, pitch))) {
                            fresh.push({ track: aTrack, tick, end, pitch, fresh: true });
                        }
                    });
                }
            }
        } else {
            diffAllTracks(before, after, beforeSignsByTrack, fresh);
        }
    } else {
        diffAllTracks(before, after, beforeSignsByTrack, fresh);
    }

    const said = [
        ...runningOn(after, tb, written),
        ...(fresh.length ? [...outOfReach(fresh, played), ...rubbing(tb, after, fresh, beforeSignsByTrack, played)] : []),
    ];
    return said.length > MOST_SAID ? [...said.slice(0, MOST_SAID), `And ${said.length - MOST_SAID} more like these.`] : said;
}

function diffAllTracks(
    before: Arrangement,
    after: Arrangement,
    beforeSignsByTrack: Map<string, Set<string>>,
    fresh: Sounding[],
): void {
    const beforeByTrack = activeMidiClipsByTrack(before);
    const afterByTrack = activeMidiClipsByTrack(after);
    for (const [key, afterClips] of afterByTrack) {
        const beforeClips = beforeByTrack.get(key);
        if (clipsUnchanged(beforeClips, afterClips)) continue;
        const beforeSigns = new Set<string>();
        if (beforeClips) {
            for (const { clip, notes } of beforeClips) {
                forEachHeardNote(clip, notes, (tick, end, pitch) => {
                    beforeSigns.add(signKey(key, tick, end, pitch));
                });
            }
        }
        beforeSignsByTrack.set(key, beforeSigns);
        for (const { track, clip, notes } of afterClips) {
            forEachHeardNote(clip, notes, (tick, end, pitch) => {
                if (!beforeSigns.has(signKey(key, tick, end, pitch))) {
                    fresh.push({ track, tick, end, pitch, fresh: true });
                }
            });
        }
    }
}

function runningOn(song: Arrangement, tb: Timebase, written: readonly Written[]): string[] {
    const spans = sectionSpans(song.locations ?? [], arrangementLengthTicks(song));
    return written.flatMap(({ track, start, end }) => {
        const here = spans.find(({ fromTick, toTick }) => start >= fromTick && start < toTick);
        const next = here && spans.find(({ fromTick }) => fromTick === here.toTick);
        // A line that goes on for bars was written for both.
        if (!next || end <= next.fromTick || end >= next.fromTick + meterAt(tb, next.fromTick).ticksPerBar) return [];
        const beats = (end - next.fromTick) / meterAt(tb, next.fromTick).ticksPerBeat;
        return beats < 0.1 ? [] : [`${track} runs on into ${next.location.name}, ${short(beats)} ${short(beats) === '1' ? 'beat' : 'beats'} of bar ${barOf(tb, next.fromTick)}.`];
    });
}

function outOfReach(fresh: readonly Sounding[], { reach, keyName, called }: Played): string[] {
    const past = new Map<string, Set<number>>();
    for (const { track, pitch } of fresh) {
        const has = reach(track);
        if (!has || (pitch >= has.low && pitch <= has.high)) continue;
        const what = `in ${called(track)}: the ${has.name} goes from ${keyName(has.low)} to ${keyName(has.high)}.`;
        past.set(what, (past.get(what) ?? new Set()).add(pitch));
    }
    return [...past].map(([what, keys]) => `${[...keys].slice(0, MOST_BARS).map(keyName).join(', ')} ${what}`);
}

/** Notes of two tracks that lie a semitone apart for a beat or more. */
function rubbing(
    tb: Timebase,
    after: Arrangement,
    fresh: readonly Sounding[],
    beforeSignsByTrack: ReadonlyMap<string, ReadonlySet<string>>,
    { pitched, keyName, called }: Played,
): string[] {
    const freshPitched = fresh.filter(({ track }) => pitched(track));
    if (!freshPitched.length) return [];

    const windows = mergeWindows(freshPitched);
    const winMin = windows[0]![0];
    const winMax = windows.at(-1)![1];
    const neighborPitches = new Set<number>();
    for (const { pitch } of freshPitched) {
        for (const offset of RUB_OFFSETS) neighborPitches.add(pitch + offset);
    }

    // Collect only fresh pitched notes and non-fresh pitched notes that overlap a fresh window at a rubbing pitch,
    // preserving exact track/clip/note order for deterministic stable sorting.
    const candidates: Sounding[] = [];
    for (const track of after.tracks) {
        if (!pitched(track)) continue;
        const key = trackKeyOf(track);
        const beforeSigns = beforeSignsByTrack.get(key);
        for (const clip of track.clips) {
            if (!clip.id || clip.mute) continue;
            const clipEnd = clip.startTick + clip.lengthTick;
            if (clip.startTick >= winMax || clipEnd <= winMin) continue;
            const source = after.sources?.[clip.sourceId];
            if (source?.kind !== 'midi' || !source.notes.length) continue;
            forEachHeardNote(clip, source.notes, (tick, end, pitch) => {
                const isFresh = beforeSigns !== undefined && !beforeSigns.has(signKey(key, tick, end, pitch));
                if (isFresh || (neighborPitches.has(pitch) && overlapsWindows(windows, tick, end))) {
                    candidates.push({ track, tick, end, pitch, fresh: isFresh });
                }
            });
        }
    }

    candidates.sort((a, b) => a.tick - b.tick);

    const found = new Map<string, { bars: number[]; ticks: number }>();
    const byPitch = new Map<number, Array<{ note: Sounding; seq: number }>>();
    const matched: Array<{ note: Sounding; seq: number; ticks: number }> = [];

    for (let seq = 0; seq < candidates.length; seq++) {
        const note = candidates[seq]!;
        const minOverlap = meterAt(tb, note.tick).ticksPerBeat * NEARLY;
        matched.length = 0;
        let bucketsHit = 0;

        for (const offset of RUB_OFFSETS) {
            const bucket = byPitch.get(note.pitch + offset);
            if (!bucket || !bucket.length) continue;
            let write = 0;
            let hitHere = false;
            for (let r = 0; r < bucket.length; r++) {
                const entry = bucket[r]!;
                if (entry.note.end <= note.tick) continue;
                if (write !== r) bucket[write] = entry;
                write++;
                const other = entry.note;
                if (other.track === note.track || !(note.fresh || other.fresh)) continue;
                const ticks = Math.min(note.end, other.end) - note.tick;
                if (ticks < minOverlap) continue;
                matched.push({ note: other, seq: entry.seq, ticks });
                hitHere = true;
            }
            bucket.length = write;
            if (hitHere) bucketsHit++;
        }

        if (bucketsHit > 1) matched.sort((a, b) => a.seq - b.seq);
        for (const { note: other, ticks } of matched) {
            const [one, two] = note.fresh ? [note, other] : [other, note];
            const what = `${keyName(one.pitch)} in ${called(one.track)} against ${keyName(two.pitch)} in ${called(two.track)}`;
            const those = found.get(what) ?? { bars: [], ticks: 0 };
            const bar = barOf(tb, note.tick);
            if (!those.bars.includes(bar)) those.bars.push(bar);
            found.set(what, { bars: those.bars, ticks: Math.max(those.ticks, ticks) });
        }

        let mine = byPitch.get(note.pitch);
        if (!mine) {
            mine = [];
            byPitch.set(note.pitch, mine);
        }
        mine.push({ note, seq });
    }

    return [...found].map(([what, { bars, ticks }]) => {
        const beats = short(Math.round((ticks / meterAt(tb, barToTick(tb, bars[0]!)).ticksPerBeat) * 4) / 4);
        return `${inBars(bars)}: ${what} for ${bars.length > 1 ? 'up to ' : ''}${beats} ${beats === '1' ? 'beat' : 'beats'}.`;
    });
}
