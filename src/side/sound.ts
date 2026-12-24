/**
 * The sound of one side of a record, as it was recorded: one take, or several
 * that the recorder began anew where a file was full and that join without a
 * gap. It is read a piece at a time where it lies, and a part of it is written
 * as a file of its own, sample for sample.
 */

import { wavData, wavHead, type WavData } from '../core/coreSamples';
import type { Bytes } from '../core/soundFiles';

/** How long each edge of a part takes to come and go, in seconds: a cut in a pause has no click. */
const EDGE = 0.005;
/** So many levels a second are kept. */
export const LEVELS = 20;
/** Of each level so many short parts are looked at: a click of the record is in one or two of them. */
const PARTS = 10;
/** A part is written so many frames at a time. */
const PIECE = 32_768;

interface Take extends WavData {
    bytes: Uint8Array;
    /** The frame of the side it begins on. */
    from: number;
}

/** What a side sounds like, for finding its pauses and for its picture. */
export interface Levels {
    /** In decibels, {@link LEVELS} a second, without clicks and rumble. */
    quiet: Float32Array;
    /** The loudest sample of the same stretches. */
    peaks: Float32Array;
}

export class SideSound {
    readonly rate: number;
    readonly channels: number;
    readonly frames: number;
    private readonly takes: readonly Take[];
    private file: File | null = null;

    /** Throws when a file is no WAV, or is not like the one before. */
    constructor(files: readonly Uint8Array[]) {
        let from = 0;
        this.takes = files.map((bytes) => {
            const data = wavData(bytes);
            if (typeof data === 'string') throw new Error(data);
            const { format, bits, channels, frames } = data;
            if (!(format === 1 && [16, 24].includes(bits)) && !(format === 3 && bits === 32)) throw new Error(`${bits} bits are not read`);
            if (channels < 1 || channels > 2) throw new Error(`${channels} channels are not read`);
            const take = { ...data, bytes, from };
            from += frames;
            return take;
        });
        const [first] = this.takes;
        if (!first || this.takes.some(({ rate, channels }) => rate !== first.rate || channels !== first.channels)) throw new Error('The takes do not fit together');
        this.rate = first.rate;
        this.channels = first.channels;
        this.frames = from;
    }

    get seconds(): number { return this.frames / this.rate; }

    /** The samples of some frames, one channel beside the other. */
    read(from: number, count: number): Float32Array {
        const { channels } = this;
        const all = new Float32Array(count * channels);
        for (const { bytes, body, frames, bits, format, from: begins } of this.takes) {
            const [start, end] = [Math.max(from, begins), Math.min(from + count, begins + frames)];
            if (start >= end) continue;
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            const width = bits / 8;
            let at = body + (start - begins) * channels * width;
            const last = (end - from) * channels;
            for (let n = (start - from) * channels; n < last; n++, at += width) {
                all[n] = format === 3 ? view.getFloat32(at, true)
                    : bits === 16 ? view.getInt16(at, true) / 0x8000
                        : (view.getUint16(at, true) | view.getInt8(at + 2) << 16) / 0x80_0000;
            }
        }
        return all;
    }

    /** All of it as one file, to be heard. */
    whole(): File {
        if (this.file) return this.file;
        const { bits: width, format: first } = this.takes[0]!;
        const sizes = this.takes.map(({ frames, bits, channels }) => frames * channels * (bits / 8));
        const same = this.takes.every(({ bits, format }) => bits === width && format === first);
        if (!same) throw new Error('The takes do not fit together');
        const length = sizes.reduce((sum, size) => sum + size, 0);
        return this.file = new File([
            wavHead(length, this.channels, this.rate, width / 8 as 2 | 3 | 4) as Bytes,
            ...this.takes.map(({ bytes, body }, n) => bytes.subarray(body, body + sizes[n]!) as Bytes),
            new Uint8Array(length & 1),
        ], 'side.wav', { type: 'audio/wav' });
    }

    /** Listen to all of it. The page is drawn in between. */
    async levels(): Promise<Levels> {
        const { rate, channels, frames } = this;
        // 44100 is no multiple of what is asked: each level begins on its own frame, or they run ahead of the record.
        const frameOf = (level: number) => Math.round((level * rate) / LEVELS);
        const count = Math.floor((frames * LEVELS) / rate);
        const quiet = new Float32Array(count);
        const peaks = new Float32Array(count);
        // The rumble of a turntable lies under the music, the hiss of its groove above most of it.
        const [low, high] = [150, 5000].map((hz) => 1 - Math.exp((-2 * Math.PI * hz) / rate));
        let [under, over] = [0, 0];
        const powers = new Float64Array(PARTS);
        const rest = breaks();
        for (let n = 0; n < count; n++) {
            const long = frameOf(n + 1) - frameOf(n);
            const samples = this.read(frameOf(n), long);
            let most = 0;
            for (let p = 0, at = 0; p < PARTS; p++) {
                let power = 0;
                const part = Math.floor(((p + 1) * long) / PARTS) - Math.floor((p * long) / PARTS);
                for (let i = 0; i < part; i++) {
                    let sum = 0;
                    for (let c = 0; c < channels; c++) {
                        const sample = samples[at++]!;
                        sum += sample;
                        most = Math.max(most, Math.abs(sample));
                    }
                    under += low! * (sum / channels - under);
                    over += high! * (sum / channels - under - over);
                    power += over * over;
                }
                powers[p] = power / Math.max(1, part);
            }
            powers.sort();
            quiet[n] = 10 * Math.log10(powers[PARTS / 2]! + 1e-12);
            peaks[n] = most;
            await rest();
        }
        return { quiet, peaks };
    }

    /** A part of it as a file, from one second to another: whole numbers of 24 bits, which hold all that a sound card hears, or floats where it is louder than those can say. */
    async part(from: number, to: number): Promise<Bytes> {
        const { rate, channels } = this;
        const start = Math.max(0, Math.round(from * rate));
        const count = Math.max(0, Math.min(this.frames, Math.round(to * rate)) - start);
        const edge = Math.min(Math.round(EDGE * rate), count >> 1);
        const rest = breaks();
        /** Go through it a piece at a time, with its edges coming and going. */
        const pieces = async (take: (samples: Float32Array, frame: number) => void) => {
            for (let frame = 0; frame < count; frame += PIECE) {
                const samples = this.read(start + frame, Math.min(PIECE, count - frame));
                for (let n = 0; n < samples.length; n++) {
                    const at = frame + Math.floor(n / channels);
                    const inside = Math.min(at, count - 1 - at);
                    if (inside < edge) samples[n]! *= inside / edge;
                }
                take(samples, frame);
                await rest();
            }
        };
        let loud = false;
        await pieces((samples) => { loud ||= samples.some((sample) => sample > 0x7f_ffff / 0x80_0000 || sample < -1); });
        const width = loud ? 4 : 3;
        const length = count * channels * width;
        const bytes = new Uint8Array(44 + length + (length & 1));
        bytes.set(wavHead(length, channels, rate, width));
        const view = new DataView(bytes.buffer);
        await pieces((samples, frame) => {
            for (let n = 0, at = 44 + frame * channels * width; n < samples.length; n++, at += width) {
                if (loud) {
                    view.setFloat32(at, samples[n]!, true);
                    continue;
                }
                const whole = Math.round(samples[n]! * 0x80_0000);
                view.setUint16(at, whole & 0xffff, true);
                view.setInt8(at + 2, whole >> 16);
            }
        });
        return bytes;
    }
}

/** The page is drawn, and what is played by hand is heard, in between: wait for it after so many milliseconds of work. */
function breaks(): () => Promise<void> | void {
    let since = performance.now();
    return () => {
        if (performance.now() - since < 12) return;
        return new Promise((done) => setTimeout(() => {
            since = performance.now();
            done();
        }));
    };
}
