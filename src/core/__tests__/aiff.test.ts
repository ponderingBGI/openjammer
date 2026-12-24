import { describe, expect, it } from 'vitest';
import { readAiff } from '../aiff';
import { asWav, readWav, tunedWav, writeWav } from '../coreSamples';

/** An AIFF of two channels at 44,100 frames a second. */
function aiff(bits: number, data: number[], how?: string): Uint8Array {
    const word = (text: string) => [...text].map((sign) => sign.charCodeAt(0));
    const long = (value: number) => [value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255];
    const comm = [0, 2, ...long(data.length / (bits / 4)), 0, bits, 0x40, 0x0e, 0xac, 0x44, 0, 0, 0, 0, 0, 0, ...(how ? [...word(how), 0, 0] : [])];
    const chunks = [...word('COMM'), ...long(comm.length), ...comm, ...word('SSND'), ...long(data.length + 8), ...long(0), ...long(0), ...data];
    return Uint8Array.from([...word('FORM'), ...long(chunks.length + 4), ...word(how ? 'AIFC' : 'AIFF'), ...chunks]);
}

describe('an AIFF', () => {
    it('is read in 16 and 24 bits, either way round', () => {
        const loud = { rate: 44_100, channels: [Float32Array.of(0.5, -1), Float32Array.of(-0.5, 0)] };
        expect(readAiff(aiff(16, [0x40, 0, 0xc0, 0, 0x80, 0, 0, 0]))).toEqual(loud);
        expect(readAiff(aiff(24, [0x40, 0, 0, 0xc0, 0, 0, 0x80, 0, 0, 0, 0, 0]))).toEqual(loud);
        expect(readAiff(aiff(16, [0, 0x40, 0, 0xc0, 0, 0x80, 0, 0], 'sowt'))).toEqual(loud);
        expect(readAiff(writeWav([Float32Array.of(0)], 48_000))).toBeNull();
    });

    it('goes in as a WAV, where no browser is asked', async () => {
        const made = await asWav(aiff(16, [0x40, 0, 0xc0, 0]), 'Kick.aif');
        expect(made).toMatchObject({ name: 'Kick.wav', wav: { rate: 44_100, frames: 1, channels: 2 } });
    });
});

it('a sound tuned up an octave has the same frames, twice as fast', async () => {
    const wav = writeWav([Float32Array.of(0.25, 0.5)], 48_000);
    const made = await tunedWav(wav, 'Flute.wav', 12);
    if (typeof made === 'string') throw new Error(made);
    expect(made.name).toBe('Flute +12.wav');
    expect(readWav(made.bytes)).toMatchObject({ rate: 96_000, frames: 2 });
    expect([made.bytes.slice(44), made.bytes.length]).toEqual([wav.slice(44), wav.length]);
});
