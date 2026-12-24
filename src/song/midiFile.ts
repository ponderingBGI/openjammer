/**
 * A standard MIDI file, read into the parts a song takes: the notes of each
 * instrument, what the file calls it and what General MIDI says it is. The
 * file's tempos and its first meter come with it.
 *
 * What the song has no place for is heard as well as notes can say it: a note
 * the pedal holds is as long as it sounded. How loud a part is in the mix and
 * where it stands are taken as they are when it begins, and one that fades in
 * from nothing is there from the start. Bends and the
 * modulation wheel stay with the notes; other controllers are left out. A file cut short gives what is there.
 */

import { pushed, type Strip, type StripLines } from './strips';
import { tidyMeters, tidyTempos } from './tempoMap';
import type { ArrangementNote, SongMeter, SongTempo } from './types';

export interface MidiPart {
    /** What the file calls it, or nothing. */
    name?: string;
    /** The General MIDI program, 0 to 127. */
    program: number;
    /** On the tenth channel, where the keys are drums. */
    drums: boolean;
    /** How loud it is in the mix, where the file says it: 1 is what General MIDI begins with. */
    gain?: number;
    /** Where it stands, where the file says it: -1 is left, 1 is right. */
    pan?: number;
    notes: ArrangementNote[];
    /** Where its bend and its modulation wheel go, in ticks as its notes are. */
    strips?: StripLines;
}

export interface MidiFile {
    parts: MidiPart[];
    tempoBpm?: number;
    /** Its tempos, where they change. */
    tempos?: SongTempo[];
    timeSignature?: [number, number];
    /** Its meters, where they change. */
    meters?: SongMeter[];
}

const DRUM_CHANNEL = 9;
const PEDAL = 64;
const WHEEL = 1;
/** The number a file sets with controller 6: its two halves, and which of them is how far the bend goes. */
const SETS = 6;
const [WHICH_LOW, WHICH_HIGH] = [100, 101];
const BEND_RANGE = 0;
const NOTHING = 127;
/** How many semitones the instruments here bend, and every other when a file does not say. */
const BENDS = 2;
const VOLUME = 7;
const PAN = 10;
const EXPRESSION = 11;
/** A channel's volume when the file says none. */
const VOLUME_AT_FIRST = 100;

/** Text of the file: UTF-8 as today's programs write it, or else the Latin letters of older ones. */
function text(bytes: Uint8Array): string {
    let read: string;
    try {
        read = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        read = new TextDecoder('latin1').decode(bytes);
    }
    return read.replace(/\p{Cc}+/gu, ' ').trim();
}

/** The bytes of one chunk, taken from the front. Past the end each reads as 0, and `more` is false. */
class Reader {
    at = 0;
    private readonly bytes: Uint8Array;
    constructor(bytes: Uint8Array) { this.bytes = bytes; }
    get more(): boolean { return this.at < this.bytes.length; }
    byte(): number { return this.bytes[this.at++] ?? 0; }
    /** A number of `count` bytes, the largest first. */
    whole(count: number): number {
        let value = 0;
        for (let n = 0; n < count; n++) value = value * 256 + this.byte();
        return value;
    }
    /** A length or a wait: seven bits a byte, four bytes at most. */
    varied(): number {
        let value = 0;
        for (let n = 0; n < 4; n++) {
            const byte = this.byte();
            value = value * 128 + (byte & 127);
            if (byte < 128) break;
        }
        return value;
    }
    take(length: number): Uint8Array {
        const part = this.bytes.subarray(this.at, this.at + length);
        this.at += length;
        return part;
    }
}

/** One channel of one track as it is read. */
interface Channel {
    part: MidiPart;
    /** The notes that sound, by key: where each is in the part, and whether only the pedal holds it. */
    sounding: Map<number, { note: ArrangementNote; let: boolean }>;
    pedal: boolean;
    /** The mix controllers the file set before the first note. */
    mix: Map<number, number>;
    /** What controller 6 sets, the high half and the low, and how many semitones its bend goes. */
    sets: [number, number];
    bends: number;
}

/** The mix controllers of a channel as a track's: the two that are loudness multiply, each as its square (General MIDI's 40 log). */
function mixOf(mix: ReadonlyMap<number, number>): Pick<MidiPart, 'gain' | 'pan'> {
    const pan = mix.get(PAN);
    const loud = ((mix.get(VOLUME) ?? VOLUME_AT_FIRST) * (mix.get(EXPRESSION) ?? 127)) / (VOLUME_AT_FIRST * 127);
    return { ...(loud !== 1 ? { gain: loud ** 2 } : {}), ...(pan !== undefined && pan !== 64 ? { pan: Math.max(-1, (pan - 64) / 63) } : {}) };
}

/** Read a MIDI file into notes of `ppq` ticks a beat. Throws, in words for the player, when it is none. */
export function readMidiFile(file: Uint8Array, ppq = 960): MidiFile {
    // A .rmi is the same file in a wrapping of its own.
    const start = [...file.subarray(0, 64).keys()].find((at) => String.fromCharCode(...file.subarray(at, at + 4)) === 'MThd');
    if (start === undefined) throw new Error('it is not a MIDI file');
    const chunks = new Reader(file.subarray(start + 4));
    const head = new Reader(chunks.take(chunks.whole(4)));
    head.whole(4); // Its format and how many tracks: the tracks themselves say both.
    const division = head.whole(2);
    // Film time counts frames of a second: at 120 beats a minute, two beats.
    const perBeat = division & 0x8000 ? ((256 - (division >> 8)) * (division & 255)) / 2 : division;
    if (!perBeat) throw new Error('it does not say how long a beat is');

    const parts: MidiPart[] = [];
    const said: SongTempo[] = [];
    const metersSaid: SongMeter[] = [];

    while (chunks.more) {
        const kind = String.fromCharCode(...chunks.take(4));
        const track = new Reader(chunks.take(chunks.whole(4)));
        if (kind !== 'MTrk') continue;
        const channels = new Map<number, Channel>();
        let called: string | undefined;
        let ticks = 0;
        let status = 0;
        const now = () => Math.round((ticks * ppq) / perBeat);
        const channelOf = (number: number): Channel => {
            let channel = channels.get(number);
            if (!channel) channels.set(number, channel = { part: { program: 0, drums: number === DRUM_CHANNEL, notes: [] }, sounding: new Map(), pedal: false, mix: new Map(), sets: [NOTHING, NOTHING], bends: BENDS });
            return channel;
        };
        const end = (channel: Channel, pitch: number) => {
            const held = channel.sounding.get(pitch);
            if (held) held.note.durTick = Math.max(1, now() - held.note.tick);
            channel.sounding.delete(pitch);
        };
        while (track.more) {
            ticks += track.varied();
            const first = track.byte();
            if (first === 0xff) {
                const what = track.byte();
                const data = track.take(track.varied());
                if (what === 0x2f) break;
                if (what === 0x03) called ??= text(data) || undefined;
                else if (what === 0x51 && data.length >= 3) said.push({ tick: now(), bpm: Math.round(6e9 / Math.max(1, new Reader(data).whole(3))) / 100 });
                else if (what === 0x58 && data.length >= 2) metersSaid.push({ tick: now(), beats: Math.min(64, data[0]! || 4), unit: 2 ** Math.min(5, data[1]!) });
                continue;
            }
            if (first >= 0xf0) {
                track.take(track.varied());
                continue;
            }
            // A status said once stands for what follows it.
            if (first >= 0x80) status = first;
            else track.at--;
            if (!status) break;
            const one = track.byte();
            const two = status >= 0xc0 && status < 0xe0 ? 0 : track.byte();
            const channel = channelOf(status & 15);
            const does = status & 0xf0;
            const push = (strip: Strip, value: number) => {
                const { part } = channel;
                if (value || part.strips?.[strip]) part.strips = { ...part.strips, [strip]: pushed(part.strips?.[strip], now(), value) };
            };
            if (does === 0x90 && two) {
                // A key sounds once at a time.
                end(channel, one);
                const note = { tick: now(), durTick: 1, pitch: one, vel: two };
                channel.part.notes.push(note);
                channel.sounding.set(one, { note, let: false });
            } else if (does === 0x80 || does === 0x90) {
                const held = channel.sounding.get(one);
                if (held && channel.pedal && !channel.part.drums) held.let = true;
                else end(channel, one);
            } else if (does === 0xb0 && one === PEDAL) {
                channel.pedal = two >= 64;
                if (!channel.pedal) for (const [pitch, held] of [...channel.sounding]) if (held.let) end(channel, pitch);
            } else if (does === 0xe0) push('bend', Math.max(-1, Math.min(1, ((one + two * 128 - 8192) / 8191) * (channel.bends / BENDS))));
            else if (does === 0xb0 && one === WHEEL) push('wheel', two / 127);
            else if (does === 0xb0 && one === WHICH_HIGH) channel.sets[0] = two;
            else if (does === 0xb0 && one === WHICH_LOW) channel.sets[1] = two;
            else if (does === 0xb0 && one === SETS) {
                if (channel.sets.every((half) => half === BEND_RANGE)) channel.bends = two;
            } else if (does === 0xb0 && !channel.part.notes.length && (one === PAN || (two && (one === VOLUME || one === EXPRESSION)))) channel.mix.set(one, two);
            else if (does === 0xc0 && !channel.part.notes.length) channel.part.program = one;
        }
        // What nothing ended goes to where the track does.
        for (const channel of channels.values()) for (const pitch of [...channel.sounding.keys()]) end(channel, pitch);
        const played = [...channels].sort(([a], [b]) => a - b).map(([, { part, mix }]) => ({ ...part, ...mixOf(mix) })).filter((part) => part.notes.length);
        // With several instruments in one track its name is the song's, not theirs.
        if (played.length === 1 && called) played[0]!.name = called;
        parts.push(...played);
    }
    if (!parts.length) throw new Error('there are no notes in it');
    const tempos = tidyTempos(said);
    const tempoBpm = (tempos ?? said)[0]?.bpm;
    const meters = tidyMeters(metersSaid, ppq);
    // Of several at one place the first is the song's.
    const [meter] = meters ?? metersSaid;
    return { parts, ...(tempoBpm ? { tempoBpm } : {}), ...(tempos ? { tempos } : {}), ...(meter ? { timeSignature: [meter.beats, meter.unit] as [number, number] } : {}), ...(meters ? { meters } : {}) };
}
