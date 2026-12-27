/**
 * What is wrong with the music an edit wrote, for an agent that does not hear
 * it: a bar with too many beats, two tracks a semitone apart, a key its
 * instrument does not have, a line that runs on into the next section. It is
 * said and not refused, for it may be meant, and of what is right nothing is.
 */

import { arrangementLengthTicks, barOf, barToTick, meterAt, timebase, type Timebase } from '../../song/time';
import { sectionSpans } from '../../song/sections';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { heldOf } from './chosen';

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
/** A semitone, close or an octave on: a seventh the other way round is a chord. */
const RUBS = new Set([1, 13]);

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

function soundingIn(song: Arrangement, before: ReadonlySet<string> = new Set()): Sounding[] {
    const clipIds = song.tracks.flatMap(({ clips }) => clips.flatMap(({ id, mute }) => (id && !mute ? [id] : [])));
    return heldOf(song, { clipIds }, true).flatMap(({ track, notes }) => notes.map(({ note, at, end }) => {
        const one = { track, tick: at, end, pitch: note.pitch };
        return { ...one, fresh: !before.has(signOf(one)) };
    }));
}
const signOf = ({ track, tick, end, pitch }: Omit<Sounding, 'fresh'>) => `${track.id ?? track.ref} ${tick} ${end} ${pitch}`;

/** What is wrong with what an edit put into the song, of what was there only where the new goes against it. */
export function whatIsWrong(before: Arrangement, after: Arrangement, written: readonly Written[], played: Played): string[] {
    const tb = timebase(after);
    const notes = soundingIn(after, new Set(soundingIn(before).map(signOf)));
    const fresh = notes.filter((note) => note.fresh);
    const said = [...runningOn(after, tb, written), ...(fresh.length ? [...outOfReach(fresh, played), ...rubbing(tb, notes, played)] : [])];
    return said.length > MOST_SAID ? [...said.slice(0, MOST_SAID), `And ${said.length - MOST_SAID} more like these.`] : said;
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
function rubbing(tb: Timebase, notes: readonly Sounding[], { pitched, keyName, called }: Played): string[] {
    const found = new Map<string, { bars: number[]; ticks: number }>();
    let sounding: Sounding[] = [];
    for (const note of notes.filter(({ track }) => pitched(track)).sort((a, b) => a.tick - b.tick)) {
        sounding = sounding.filter(({ end }) => end > note.tick);
        for (const other of sounding) {
            const ticks = Math.min(note.end, other.end) - note.tick;
            if (other.track === note.track || !(note.fresh || other.fresh) || !RUBS.has(Math.abs(note.pitch - other.pitch)) || ticks < meterAt(tb, note.tick).ticksPerBeat * NEARLY) continue;
            const [one, two] = note.fresh ? [note, other] : [other, note];
            const what = `${keyName(one.pitch)} in ${called(one.track)} against ${keyName(two.pitch)} in ${called(two.track)}`;
            const those = found.get(what) ?? { bars: [], ticks: 0 };
            const bar = barOf(tb, note.tick);
            if (!those.bars.includes(bar)) those.bars.push(bar);
            found.set(what, { bars: those.bars, ticks: Math.max(those.ticks, ticks) });
        }
        sounding.push(note);
    }
    return [...found].map(([what, { bars, ticks }]) => {
        const beats = short(Math.round((ticks / meterAt(tb, barToTick(tb, bars[0]!)).ticksPerBeat) * 4) / 4);
        return `${inBars(bars)}: ${what} for ${bars.length > 1 ? 'up to ' : ''}${beats} ${beats === '1' ? 'beat' : 'beats'}.`;
    });
}
