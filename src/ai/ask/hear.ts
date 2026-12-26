/**
 * `listen`: a part of the song as it sounds, for a model that has ears, and
 * what can be measured of it for every one. It is made by the engine beside
 * what plays, so nobody else hears it; `now` takes what comes out at the
 * moment instead, for one who plays without a song.
 */

import { renderCurrentSong, renderSongInPage } from '../../components/Export/coreSongExport';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { isComparing } from '../../core/compare';
import { fetchRender, type RenderAsk, type RenderOutcome } from '../../core/coreRender';
import { inWebCore } from '../../core/coreSwitch';
import { Loudness } from '../../core/loudness';
import { readSound } from '../../core/readSound';
import { sectionNamed } from '../../song/goTo';
import { sectionSpans } from '../../song/sections';
import { arrangementLengthTicks, barStart, barToTick, formatBarBeat, meterAt, tickToSeconds, timebase } from '../../song/time';
import type { Arrangement } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { asMusic, atRate } from '../voice/ear';
import { songId } from '../../core/coreSongNotes';
import { SINK_KIND } from './listen';
import { isCalled } from './music';
import type { Found } from './runTool';

/** The longest part at once: more is more than a model keeps in its ears. */
const LONGEST_S = 60;
/** How long `now` listens. */
const NOW_S = 8;
const EVERY_MS = 100;
/** What a model hears it at: above, there is little that it would tell apart. */
const FOR_EARS = 24_000;

export interface Heard extends Found {
    /** What was heard, as a `data:` address. */
    sound?: string;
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
    const span = sectionSpans(song.locations ?? [], arrangementLengthTicks(song)).find(({ location }) => location.id === id);
    return id !== undefined && span ? { from: span.fromTick, to: span.toTick } : null;
}

const db = (level: number) => (level > 0 ? (20 * Math.log10(level)).toFixed(1) : '-inf');

/** What is measured of a sound: how loud it is, and each second of it, for one who cannot hear where it grows. */
function measured(sides: readonly Float32Array[], rate: number): string {
    const { length } = sides[0]!;
    const all = new Loudness(rate, sides.length);
    const seconds: string[] = [];
    let over = 0;
    for (let from = 0; from < length; from += rate) {
        const frames = Math.min(rate, length - from);
        const samples = new Float32Array(frames * sides.length);
        let peak = 0;
        sides.forEach((side, at) => {
            for (let k = 0; k < frames; k++) {
                const sample = side[from + k]!;
                samples[k * sides.length + at] = sample;
                peak = Math.max(peak, Math.abs(sample));
                if (Math.abs(sample) >= 1) over++;
            }
        });
        all.push(samples);
        seconds.push(db(peak));
    }
    if (all.peak < 1e-4) return SILENT;
    return `${all.lufs === null ? '' : `${all.lufs.toFixed(1)} LUFS, `}peak ${db(all.peak)} dB${over ? `, and ${over} samples are too loud and cut off` : ''}. The peak of each second, in dB: ${seconds.join(' ')}.`;
}

const SILENT = 'It is silent.';

/** One side of what is heard, as a model takes it. */
const mono = (sides: readonly Float32Array[]) => (sides.length === 1 ? sides[0]! : sides[0]!.map((sample, i) => (sample + sides[1]![i]!) / 2));

/** What was heard, with what is measured of it. Nobody needs ears for silence. */
function heardAs(what: string, sides: readonly Float32Array[], rate: number): Heard {
    const how = measured(sides, rate);
    return { ok: true, summary: `${what} ${how}`, ...(how === SILENT ? {} : { sound: asMusic(atRate(mono(sides), rate, FOR_EARS), FOR_EARS) }) };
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
            pieces[at]!.push(mono(Array.from({ length: Math.min(2, piece.channels) }, (_, side) => piece.samples.filter((_, i) => i % piece.channels === side))));
        }
        await new Promise((resolve) => setTimeout(resolve, EVERY_MS));
    }
    const heard = new Float32Array(Math.max(...pieces.map((some) => some.reduce((sum, { length }) => sum + length, 0))));
    for (const [n, some] of pieces.entries()) {
        let at = 0;
        for (const piece of some) for (const sample of piece) heard[at++]! += sample * outs[n]!.loud;
    }
    if (!heard.length) return no('the engine gave no sound.');
    return heardAs(`What came out just now, for ${(heard.length / rate).toFixed(1)} s.`, [heard], rate);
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
    if (from >= end) return no(`the song is over at ${formatBarBeat(timebase(song), end)}.`);
    const only = word('only');
    const track = only === undefined ? undefined : song.tracks.find((one) => isCalled(one, only));
    if (only !== undefined && !track) return no(`there is no track ${only}: they are ${song.tracks.map((one) => songId(one.id ?? one.ref)).join(', ')}.`);
    const tb = timebase(song);
    const begins = tickToSeconds(song, from);
    const takes = (tick: number) => tickToSeconds(song, tick) - begins;
    let until = to;
    // Whole bars of it, where that is more than fits.
    while (takes(until) > LONGEST_S && barStart(tb, until - 1) > from) until = barStart(tb, until - 1);
    const seconds = takes(until);
    // What rings on after the last note is a part of how it ends.
    const tail = until === end ? 1.5 : 0;
    const ask: RenderAsk = { length: 'song', until: until / tb.ppq, tail, rate: 48_000, bits: '16', format: 'wav', name: 'listen', ...(track ? { only: track.id ?? track.ref } : {}) };
    const line = { session: binding.session, idle: () => binding.idle() };
    let bytes: Uint8Array | string;
    let notes: string[];
    if (inWebCore()) {
        const outcome = await renderSongInPage(line, ask, 'listen.wav', {}, () => {});
        if (outcome.status !== 'rendered') return no(whyNot(outcome));
        bytes = new Uint8Array(await outcome.file.arrayBuffer());
        ({ notes } = outcome);
    } else {
        const outcome = await renderCurrentSong(line, { ...ask, from: begins });
        if (outcome.status !== 'rendered') return no(whyNot(outcome));
        bytes = await fetchRender(binding.session, outcome.rendered);
        ({ notes } = outcome);
    }
    if (typeof bytes === 'string') return no(bytes);
    const read = await readSound(bytes);
    // A page's own engine gives all of it from the start.
    const frames = Math.round((seconds + tail) * read.rate);
    const sides = read.channels.map((side) => side.subarray(Math.max(0, side.length - frames)));
    const rest = until < to ? ` There is more, up to ${formatBarBeat(tb, to)}: listen to that by its bars.` : '';
    const said = heardAs(`${track ? `Only ${track.name ?? track.ref}, without the master` : 'The song'} from ${formatBarBeat(tb, from)} to ${formatBarBeat(tb, until)}, ${seconds.toFixed(1)} s.${rest}`, sides, read.rate);
    // A microphone is silent here: what was sung is in the song.
    const told = notes.filter((note) => !note.startsWith('audio.in hears silence'));
    return told.length ? { ...said, summary: `${said.summary} The engine said: ${told.join(' ')}` } : said;
}


const whyNot = (outcome: Exclude<RenderOutcome, { status: 'rendered' }> | { status: string; why?: string; reasons?: string[] }): string =>
    ('why' in outcome && outcome.why) || ('reasons' in outcome && outcome.reasons?.join('; ')) || 'it was stopped.';
