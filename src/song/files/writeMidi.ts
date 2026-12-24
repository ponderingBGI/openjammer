/**
 * The song's notes as a standard MIDI file, with its tempos, its meters and its
 * marks: one track for each track of the song that has notes, bent as they are. Every program
 * that makes music opens it, Pro Tools and Ableton Live too, beside one sound
 * file per track. `midiFile.ts` reads it back.
 */

import type { Arrangement, ArrangementTrack } from '../types';
import { buildTempoMap, tickToSeconds } from '../tempoMap';
import { notesAsHeard, stripAsHeard, type HeardNote } from './asHeard';

/** Whether a track plays drums, which General MIDI keeps on a channel of their own. */
type IsDrums = (track: ArrangementTrack) => boolean;

const DRUM_CHANNEL = 9;

/** A wait or a length: seven bits a byte, the largest first. */
function varied(value: number): number[] {
    const bytes = [value & 127];
    for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) bytes.unshift((rest & 127) | 128);
    return bytes;
}

const long = (value: number): number[] => [24, 16, 8, 0].map((by) => (value >>> by) & 255);
const said = (kind: number, bytes: Iterable<number>): number[] => {
    const all = [...bytes];
    return [0xff, kind, ...varied(all.length), ...all];
};
const text = (kind: number, words: string): number[] => said(kind, new TextEncoder().encode(words));

interface Event {
    tick: number;
    bytes: number[];
}

/** Events in their order, each with the wait before it, as a chunk of the file. */
function chunk(events: readonly Event[]): number[] {
    const body: number[] = [];
    let at = 0;
    for (const { tick, bytes } of [...events].sort((a, b) => a.tick - b.tick)) {
        for (const byte of [...varied(tick - at), ...bytes]) body.push(byte);
        at = tick;
    }
    body.push(0, ...said(0x2f, []));
    return [...new TextEncoder().encode('MTrk'), ...long(body.length), ...body];
}

/** Notes with no key that sounds twice at a time: the next one ends it, as a player's finger does. */
function oneAtATime(notes: readonly HeardNote[]): HeardNote[] {
    const last = new Map<number, HeardNote>();
    const kept: HeardNote[] = [];
    for (const one of notes) {
        const before = last.get(one.pitch);
        if (before?.tick === one.tick) {
            before.endTick = Math.max(before.endTick, one.endTick);
            continue;
        }
        if (before) before.endTick = Math.min(before.endTick, one.tick);
        const note = { ...one };
        last.set(one.pitch, note);
        kept.push(note);
    }
    return kept;
}

/** The tempos. A MIDI file has none that glide: there it goes in steps of a quarter of a beat, each as fast as it takes to be on time at the next. */
function pace(song: Arrangement): Event[] {
    const map = buildTempoMap(song);
    const beat = (tick: number, micros: number): Event => ({ tick, bytes: said(0x51, long(Math.round(micros)).slice(1)) });
    const step = Math.max(1, Math.round(map.ppq / 4));
    const tempos = song.tempos ?? [{ tick: 0, bpm: song.tempoBpm }];
    return tempos.flatMap(({ tick, bpm, glide }, at) => {
        const end = tempos[at + 1]?.tick;
        if (!glide || end === undefined) return [beat(tick, 6e7 / bpm)];
        return Array.from({ length: Math.ceil((end - tick) / step) }, (_, n) => {
            const [from, to] = [tick + n * step, Math.min(end, tick + (n + 1) * step)];
            return beat(from, ((tickToSeconds(map, to) - tickToSeconds(map, from)) * 1e6 * map.ppq) / (to - from));
        });
    });
}

/** The tempos, the meters and the marks: the first track, which every program reads them from. */
function clock(song: Arrangement): Event[] {
    const [beats, unit] = song.timeSignature ?? [4, 4];
    const meters = song.meters ?? [{ tick: 0, beats, unit }];
    return [
        { tick: 0, bytes: text(0x03, song.name) },
        ...pace(song),
        ...meters.map((meter) => ({ tick: meter.tick, bytes: said(0x58, [meter.beats, Math.round(Math.log2(meter.unit)), 24, 8]) })),
        ...(song.locations ?? []).filter(({ kind, name }) => name && (kind === 'mark' || kind === 'section')).map(({ startTick, name }) => ({ tick: Math.max(0, startTick), bytes: text(0x06, name) })),
    ];
}

/** The song as a MIDI file, or undefined when nothing in it plays a note. */
export function writeMidiFile(song: Arrangement, isDrums: IsDrums = () => false): Uint8Array<ArrayBuffer> | undefined {
    const played = song.tracks.map((track) => ({ track, notes: oneAtATime(notesAsHeard(song, track)) })).filter(({ notes }) => notes.length);
    if (!played.length) return undefined;
    let next = 0;
    const ppq = song.ppq ?? 960;
    const step = Math.max(1, Math.round(ppq / 32));
    const tracks = played.map(({ track, notes }) => {
        const channel = isDrums(track) ? DRUM_CHANNEL : [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15][next++ % 15]!;
        return chunk([
            { tick: 0, bytes: text(0x03, track.name ?? 'Track') },
            // Full up is two semitones in every program that is told nothing else, as it is here.
            ...stripAsHeard(song, track, 'bend', step).map(({ tick, value }) => {
                const bend = Math.round(8192 + 8191 * value);
                return { tick, bytes: [0xe0 | channel, bend & 127, bend >> 7] };
            }),
            ...stripAsHeard(song, track, 'wheel', step).map(({ tick, value }) => ({ tick, bytes: [0xb0 | channel, 1, Math.round(127 * value)] })),
            // Where one ends and the next begins on one tick, the end comes first.
            ...notes.map(({ endTick, pitch }) => ({ tick: endTick, bytes: [0x80 | channel, pitch, 64] })),
            ...notes.map(({ tick, pitch, vel }) => ({ tick, bytes: [0x90 | channel, pitch, vel] })),
        ]);
    });
    return new Uint8Array([...new TextEncoder().encode('MThd'), ...long(6), 0, 1, 0, tracks.length + 1, ppq >> 8, ppq & 255, ...chunk(clock(song)), ...tracks.flat()]);
}
