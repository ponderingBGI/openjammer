/**
 * `listen`: the song as it sounds, for a model that has ears, and what can be
 * measured of it for every one. All of it, some bars, some of its tracks
 * together, or each instrument by itself one after the other. It is made by
 * the engine beside what plays, so nobody else hears it; `now` takes what comes
 * out at the moment instead, for one who plays without a song.
 */

import { renderCurrentSong, renderSongInPage } from '../../components/Export/coreSongExport';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { isComparing } from '../../core/compare';
import { fetchRender, type RenderAsk, type RenderOutcome } from '../../core/coreRender';
import { inWebCore } from '../../core/coreSwitch';
import { readSound } from '../../core/readSound';
import { sectionNamed } from '../../song/goTo';
import { heardOf } from '../../song/rounds';
import { sectionSpans } from '../../song/sections';
import { arrangementLengthTicks, barStart, barToTick, formatBarBeat, meterAt, tickToBarBeat, tickToSeconds, timebase } from '../../song/time';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { asMusic, atRate } from '../voice/ear';
import { SINK_KIND } from './listen';
import { analyzeAudio, course, formatMeasured, mixDiagnostics, mono, sectionArc, SILENT, stemMasking, type SectionSpanSec, type StemMeasurement } from './measure';
import { isCalled } from './music';
import type { Found } from './runTool';
import { roundsOf } from '../../song/rounds';

/** The longest at once: a whole song, for nearly all. */
const LONGEST_S = 300;
/** How long `now` listens. */
const NOW_S = 8;
const EVERY_MS = 100;
/** What a model hears it at: above, there is little that it would tell apart. */
const FOR_EARS = 24_000;
/** What is longer comes at a lower rate, which keeps it small enough to send. */
const LONG_S = 90;
const FOR_LONG = 16_000;
/** `each`: so much of an instrument where nobody says which bars, with a gap before the next. */
const EACH_S = 8;
const GAP_S = 0.5;
const MOST_EACH = 24;
/** Maximum track names listed in `In it:` before summarizing the rest. */
const MOST_LISTED_TRACKS = 24;
/** At most so many places are told by their second. */
const MOST_MARKS = 16;
/** What rings on after the last note is a part of how it ends. */
const TAIL_S = 1.5;

export interface Heard extends Found {
    /** What was heard, as a `data:` address. */
    sound?: string;
}

interface Sound {
    sides: Float32Array[];
    rate: number;
    notes: string[];
}

const no = (why: string): Heard => ({ ok: false, summary: `listen: ${why}` });

/** A bar, a bar and its beat, or a section: from where to where it is. */
function place(song: Arrangement, said: string): { from: number; to: number } | null {
    const tb = timebase(song);
    const [, bar, beat] = /^(\d+)(?:\.(\d+(?:\.\d+)?))?$/.exec(said.trim()) ?? [];
    if (bar) {
        const start = barToTick(tb, Number(bar));
        const from = start + (beat ? (Number(beat) - 1) * meterAt(tb, start).ticksPerBeat : 0);
        return Number(bar) >= 1 ? { from, to: beat ? from : barToTick(tb, Number(bar) + 1) } : null;
    }
    const id = sectionNamed(said, song);
    const span = spansOf(song).find(({ location }) => location.id === id);
    return id !== undefined && span ? { from: span.fromTick, to: span.toTick } : null;
}

const spansOf = (song: Arrangement) => sectionSpans(song.locations ?? [], arrangementLengthTicks(song));
const called = (track: ArrangementTrack) => track.name ?? track.ref;

/** What of a track plays between two places: the notes that begin there, or whether a recording does. */
function playsIn(song: Arrangement, track: ArrangementTrack, from: number, to: number): number {
    let count = 0;
    for (const clip of track.clips) {
        if (clip.mute || clip.startTick >= to || clip.startTick + clip.lengthTick <= from) continue;
        const source = song.sources?.[clip.sourceId];
        if (source?.kind !== 'midi') {
            count += 1;
            continue;
        }
        const rounds = roundsOf(clip);
        for (const note of source.notes) {
            for (const h of heardOf(note, clip, rounds)) {
                if (h.tick >= from && h.tick < to) count++;
            }
        }
    }
    return count;
}

/** The bars from `from` to `to`, by where they begin. */
function barsIn(song: Arrangement, from: number, to: number): number[] {
    const tb = timebase(song);
    const bars = [];
    for (let bar = tickToBarBeat(tb, from).bar; ; bar++) {
        const tick = barToTick(tb, bar);
        if (tick >= to) return bars;
        if (tick >= from) bars.push(tick);
    }
}

/** Where a track plays the most: as many whole bars as {@link EACH_S} holds, computed in a single pass over its clips. */
function busiest(song: Arrangement, track: ArrangementTrack, from: number, to: number): { from: number; to: number } {
    const bars = barsIn(song, from, to);
    if (!bars.length) return { from, to };
    const n = bars.length;
    const perBar = new Int32Array(n);
    const barIndex = (tick: number): number => {
        let lo = 0;
        let hi = n - 1;
        while (lo <= hi) {
            const mid = (lo + hi) >> 1;
            if (bars[mid]! <= tick) lo = mid + 1;
            else hi = mid - 1;
        }
        return hi;
    };
    for (const clip of track.clips) {
        const clipEnd = clip.startTick + clip.lengthTick;
        if (clip.mute || clip.startTick >= to || clipEnd <= from) continue;
        const source = song.sources?.[clip.sourceId];
        if (source?.kind !== 'midi') {
            const firstIdx = Math.max(0, barIndex(Math.max(from, clip.startTick)));
            const lastIdx = Math.min(n - 1, barIndex(Math.min(to, clipEnd) - 1));
            for (let b = firstIdx; b <= lastIdx; b++) perBar[b]! += 1;
            continue;
        }
        const rounds = roundsOf(clip);
        for (const note of source.notes) {
            for (const h of heardOf(note, clip, rounds)) {
                if (h.tick < from || h.tick >= to) continue;
                const b = barIndex(h.tick);
                if (b >= 0 && b < n) perBar[b]! += 1;
            }
        }
    }
    const prefix = new Int32Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + perBar[i]!;
    const barSecs = bars.map((t) => tickToSeconds(song, t));
    const endSec = tickToSeconds(song, to);

    let best = { from, to: Math.min(to, bars[1] ?? to), count: -1 };
    let last = 1;
    for (let at = 0; at < n; at++) {
        if (last < at + 1) last = at + 1;
        const startSec = barSecs[at]!;
        while (last < n && (last + 1 < n ? barSecs[last + 1]! : endSec) - startSec <= EACH_S) last++;
        const end = bars[last] ?? to;
        const count = prefix[Math.min(last, n)]! - prefix[at]!;
        if (count > best.count) best = { from: bars[at]!, to: end, count };
    }
    return best;
}

/** Where in the sound the bars and sections are: a listener knows seconds, and the song is written in bars. */
function clock(song: Arrangement, from: number, to: number): { said: string; starts: number[]; every: number; sections: SectionSpanSec[] } {
    const at = (tick: number) => tickToSeconds(song, tick) - tickToSeconds(song, from);
    const tb = timebase(song);
    const bars = barsIn(song, from, to);
    let every = 1;
    while (bars.length / every > MOST_MARKS) every *= 2;
    const marked = bars.filter((_, k) => k % every === 0);
    const rawSections = spansOf(song).filter(({ fromTick, toTick }) => fromTick < to && toTick > from);
    const sections: SectionSpanSec[] = rawSections.map(({ location, fromTick, toTick }) => ({
        name: location.name,
        fromSec: Math.max(0, at(fromTick)),
        toSec: Math.max(0, at(Math.min(to, toTick))),
    }));
    const said = [
        `Bars by their second in it: ${marked.map((tick) => `${tickToBarBeat(tb, tick).bar}=${at(tick).toFixed(1)}`).join(' ')}.`,
        ...(rawSections.length ? [`Sections: ${rawSections.map(({ location, fromTick }) => `${location.name}=${Math.max(0, at(fromTick)).toFixed(1)}`).join(', ')}.`] : []),
    ].join(' ');
    return { said, starts: marked.map(at), every, sections };
}

/** As a model takes it. */
function forEars(sound: Float32Array, rate: number): string {
    const to = sound.length / rate > LONG_S ? FOR_LONG : FOR_EARS;
    return asMusic(atRate(sound, rate, to), to);
}

/** How long a listen waits for a render that is not its own: an export, or what a page that closed left running. */
const FREE_WITHIN_MS = 90_000;
const ASK_AGAIN_MS = 1_500;
const IS_BUSY = /one render at a time/;

/** Asks for a render until the engine is free to take it. */
export async function whenFree<T extends { status: string; reasons?: string[] }>(render: () => Promise<T>, within = FREE_WITHIN_MS, every = ASK_AGAIN_MS): Promise<T> {
    for (const until = performance.now() + within; ; await new Promise((resolve) => setTimeout(resolve, every))) {
        const outcome = await render();
        const busy = outcome.status === 'refused' && outcome.reasons?.some((reason) => IS_BUSY.test(reason));
        if (!busy || performance.now() >= until) return outcome;
    }
}

/** The engine renders one at a time: who asks while it does so waits. */
let rendering: Promise<unknown> = Promise.resolve();
function inTurn<T>(work: () => Promise<T>): Promise<T> {
    const mine = rendering.then(work, work);
    rendering = mine.catch(() => {});
    return mine;
}

/** Render a part of the song, of all tracks or of some: its two sides and what the engine said, or why there is none. */
async function sounds(binding: CoreGraphBinding, song: Arrangement, from: number, to: number, tail: number, only?: readonly ArrangementTrack[]): Promise<Sound | string> {
    const begins = tickToSeconds(song, from);
    const seconds = tickToSeconds(song, to) - begins;
    const ask: RenderAsk = { length: 'song', until: to / timebase(song).ppq, tail, rate: 48_000, bits: '16', format: 'wav', name: 'listen', ...(only ? { only: only.map(({ id, ref }) => id ?? ref) } : {}) };
    const line = { session: binding.session, idle: () => binding.idle() };
    let bytes: Uint8Array | string;
    let notes: string[];
    if (inWebCore()) {
        const outcome = await inTurn(() => renderSongInPage(line, ask, 'listen.wav', {}, () => {}));
        if (outcome.status !== 'rendered') return whyNot(outcome);
        bytes = new Uint8Array(await outcome.file.arrayBuffer());
        ({ notes } = outcome);
    } else {
        const outcome = await inTurn(() => whenFree(() => renderCurrentSong(line, { ...ask, from: begins })));
        if (outcome.status !== 'rendered') return whyNot(outcome);
        bytes = await fetchRender(binding.session, outcome.rendered);
        ({ notes } = outcome);
    }
    if (typeof bytes === 'string') return bytes;
    const read = await readSound(bytes);
    // A page's own engine gives all of it from the start.
    const frames = Math.round((seconds + tail) * read.rate);
    return { sides: read.channels.map((side) => side.subarray(Math.max(0, side.length - frames))), rate: read.rate, notes };
}

/** Downmix interleaved tap samples (up to first 2 channels) to mono in a single pass. */
function tapMono(samples: Float32Array, channels: number): Float32Array {
    if (channels <= 1) return samples;
    const frames = Math.floor(samples.length / channels);
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
        const base = i * channels;
        out[i] = (samples[base]! + samples[base + 1]!) * 0.5;
    }
    return out;
}

async function listenNow(binding: CoreGraphBinding, seconds: number): Promise<Heard> {
    const { patch } = binding.model();
    // As loud as each speaker lets it out.
    const outs = [...patch.nodes].flatMap(([id, { kind, sets }]) => {
        const ref = kind === SINK_KIND ? patch.wires.get(`${id}.audio`) : undefined;
        return ref ? [{ ref, loud: Number(sets.get('mute') ?? 0) >= 0.5 ? 0 : Number(sets.get('volume') ?? 1) }] : [];
    });
    if (!outs.length) return no('nothing is wired to an audio.out, so nothing is heard.');
    const pieces = outs.map(() => [] as Float32Array[]);
    const next = new Map<string, number>();
    let rate = 48_000;
    const until = performance.now() + seconds * 1_000;
    while (performance.now() < until) {
        for (const [at, { ref }] of outs.entries()) {
            // Two speakers may play one sound.
            const one = `${at} ${ref}`;
            const piece = await binding.session.tap(ref, next.get(one));
            if (!piece) continue;
            rate = piece.rate;
            next.set(one, piece.frame + piece.samples.length / piece.channels);
            pieces[at]!.push(tapMono(piece.samples, piece.channels));
        }
        await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
    }
    const heard = new Float32Array(Math.max(...pieces.map((some) => some.reduce((sum, { length }) => sum + length, 0))));
    for (const [n, some] of pieces.entries()) {
        let at = 0;
        const loud = outs[n]!.loud;
        for (const piece of some) for (let i = 0; i < piece.length; i++) heard[at++]! += piece[i]! * loud;
    }
    if (!heard.length) return no('the engine gave no sound.');
    const analysis = analyzeAudio([heard], rate);
    const how = formatMeasured(analysis);
    const all = heard.length / rate;
    const summary = `What came out just now, for ${all.toFixed(1)} s: ${how}.`;
    if (how === SILENT) return { ok: true, summary: `${summary} It is what plays at this moment: the song is heard with \`from\` and \`to\`, whether it plays or not.` };
    const starts = Array.from({ length: Math.ceil(all) }, (_, second) => second);
    const diag = mixDiagnostics(analysis);
    return {
        ok: true,
        summary: [summary, diag, `How loud each second is, in dB: ${course([heard], rate, starts)}.`].filter(Boolean).join('\n'),
        sound: forEars(heard, rate),
    };
}

/** Each of `tracks` by itself, one after the other in one sound. */
async function listenToEach(binding: CoreGraphBinding, song: Arrangement, tracks: readonly ArrangementTrack[], part: { from: number; to: number }, given: boolean): Promise<Heard> {
    const tb = timebase(song);
    const playing = tracks.filter((track) => playsIn(song, track, part.from, part.to) > 0);
    if (!playing.length) return no('none of these plays there.');
    const some = playing.slice(0, MOST_EACH);
    const pieces: Float32Array[] = [];
    const lines: string[] = [];
    const stems: StemMeasurement[] = [];
    let rate = 48_000;
    let at = 0;
    for (const track of some) {
        const { from, to } = given && tickToSeconds(song, part.to) - tickToSeconds(song, part.from) <= 2 * EACH_S ? part : busiest(song, track, part.from, part.to);
        const got = await sounds(binding, song, from, to, GAP_S, [track]);
        if (typeof got === 'string') return no(got);
        rate = got.rate;
        const analysis = analyzeAudio(got.sides, rate);
        const how = formatMeasured(analysis);
        const seconds = got.sides[0]!.length / rate;
        const bars = `${formatBarBeat(tb, from)} to ${formatBarBeat(tb, to)}`;
        const voice = binding.model().patch.nodes.get(track.ref)?.kind;
        const warn = analysis.notes.length ? ` [${analysis.notes.join('; ')}]` : '';
        lines.push(`${called(track)}${voice && voice !== 'timeline.track' ? ` (${voice})` : ''}, ${bars}: ${how === SILENT ? 'silent, though it has notes there: its sound reaches no audio.out, or is turned off' : `from ${at.toFixed(1)} s, ${how}${warn}`}`);
        if (how === SILENT) continue;
        stems.push({ name: called(track), analysis });
        pieces.push(mono(got.sides));
        at += seconds;
    }
    const masking = stemMasking(stems);
    const quiet = tracks.length - playing.length;
    const rest = [
        ...(masking ? [masking] : []),
        ...(playing.length > some.length ? [`${playing.length - some.length} more are left out: name them in \`only\`.`] : []),
        ...(quiet ? [`${quiet} play nothing there.`] : []),
    ];
    const summary = [`Each by itself, one after the other, as loud as it is in the song and without the master:`, ...lines, ...rest].join('\n');
    if (!pieces.length) return { ok: true, summary };
    const all = new Float32Array(pieces.reduce((sum, { length }) => sum + length, 0));
    let to = 0;
    for (const piece of pieces) {
        all.set(piece, to);
        to += piece.length;
    }
    return { ok: true, summary, sound: forEars(all, rate) };
}

export async function listenToSong(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<Heard> {
    if (args.now === true) return listenNow(binding, NOW_S);
    // Another one is heard in place of it, and what plays is not to change for a listener.
    if (isComparing()) return no('they compare the song with a finished one, and that is what is heard. `now` hears it too; the song itself can be listened to once they are back at it.');
    const song = useArrangementStore.getState().arrangement;
    const end = song ? arrangementLengthTicks(song) : 0;
    if (!song || !end) return no('there is no music on the timeline. `now` hears what comes out at the moment.');
    const word = (key: string) => (args[key] === undefined || args[key] === '' ? undefined : String(args[key]));
    const [first, last] = [word('from'), word('to')];
    // One of them alone, whichever, is that place.
    const start = first === undefined && last === undefined ? { from: 0, to: end } : place(song, (first ?? last)!);
    const stop = last === undefined ? start : place(song, last);
    if (!start || !stop) return no(`there is no ${String(!start ? (first ?? last) : last)}: a place is a bar (5), a beat of it (5.3) or a section by its name.`);
    const from = start.from;
    // One place is that bar or section; a beat alone is from there on.
    const to = Math.min(end, stop.to > from ? stop.to : end);
    const tb = timebase(song);
    if (from >= end) return no(`the song is over at ${formatBarBeat(tb, end)}.`);
    const names = (Array.isArray(args.only) ? args.only.map(String) : (word('only') ?? '').split(',')).map((name) => name.trim()).filter(Boolean);
    const there = song.tracks.filter(({ aside }) => !aside);
    const only: ArrangementTrack[] = [];
    for (const name of names) {
        // By its own name, and else by the instrument it plays: an agent calls it by either.
        const track = song.tracks.find((one) => isCalled(one, name)) ?? there.find((one) => called(one).toLowerCase() === name.toLowerCase()) ?? there.find(({ ref }) => ref === name);
        if (!track) {
            const shown = there.slice(0, 12).map(called);
            const more = there.length > shown.length ? `, and ${there.length - shown.length} more` : '';
            return no(`there is no track ${name}: they are ${shown.join(', ')}${more}.`);
        }
        only.push(track);
    }
    if (args.each === true) return listenToEach(binding, song, only.length ? only : there, { from, to }, first !== undefined || last !== undefined);
    const takes = (tick: number) => tickToSeconds(song, tick) - tickToSeconds(song, from);
    let until = to;
    // Whole bars of it, where that is more than fits.
    while (takes(until) > LONGEST_S && barStart(tb, until - 1) > from) until = barStart(tb, until - 1);
    const got = await sounds(binding, song, from, until, until === end ? TAIL_S : 0, only.length ? only : undefined);
    if (typeof got === 'string') return no(got);
    const { sides, rate } = got;
    const analysis = analyzeAudio(sides, rate);
    const how = formatMeasured(analysis);
    const diag = mixDiagnostics(analysis);
    const what = only.length ? `Only ${only.map(called).join(' and ')}, without the master` : until - from === end ? 'The whole song' : 'The song';
    const { said, starts, every, sections } = clock(song, from, until);
    const arc = how === SILENT ? '' : sectionArc(sides, rate, sections);
    const plays = (only.length ? only : there).filter((track) => playsIn(song, track, from, until) > 0);
    const playsListed = plays.slice(0, MOST_LISTED_TRACKS).map(called);
    const playsMore = plays.length > playsListed.length ? `, and ${plays.length - playsListed.length} more` : '';
    // A microphone is silent here: what was sung is in the song.
    const told = got.notes.filter((note) => !note.startsWith('audio.in hears silence'));
    const summary = [
        `${what} from ${formatBarBeat(tb, from)} to ${formatBarBeat(tb, until)}, ${takes(until).toFixed(1)} s: ${how}.`,
        ...(how === SILENT ? [] : [diag, arc, said, ...(starts.length > 1 ? [`How loud ${every > 1 ? `each ${every} bars are` : 'each bar is'}, in dB: ${course(sides, rate, starts)}.`] : [])]),
        ...(only.length ? [] : [`In it: ${playsListed.join(', ') || 'no track'}${playsMore}.`]),
        ...(until < to ? [`There is more, up to ${formatBarBeat(tb, to)}: listen to that by its bars.`] : []),
        ...(told.length ? [`The engine said: ${told.join(' ')}`] : []),
    ].filter(Boolean).join('\n');
    return { ok: true, summary, ...(how === SILENT ? {} : { sound: forEars(mono(sides), rate) }) };
}

const whyNot = (outcome: Exclude<RenderOutcome, { status: 'rendered' }> | { status: string; why?: string; reasons?: string[] }): string =>
    ('why' in outcome && outcome.why) || ('reasons' in outcome && outcome.reasons?.join('; ')) || 'it was stopped.';
