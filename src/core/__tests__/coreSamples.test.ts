import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readWav, shapeOf, writeWav } from '../coreSamples';

describe('samples for audio.sample', () => {
    it('reads the shipped kick, and a float WAV it writes, as the kind does', () => {
        const kick = readFileSync(join(process.cwd(), 'core/examples/kick.oj.blobs/e64574dc2c2eb8c2c4ef6d42daae2751d37c9d46055a51ebb98cdf836b316d0c'));
        const wav = readWav(new Uint8Array(kick));
        expect(typeof wav).toBe('object');
        if (typeof wav === 'string') return;
        expect(wav.frames).toBeGreaterThan(1000);
        const shape = shapeOf(wav);
        expect(shape.peaks).toHaveLength(64);
        expect(Math.max(...shape.peaks)).toBeGreaterThan(0.1);

        const left = Float32Array.from({ length: 480 }, (_, i) => Math.sin(i / 10) * 0.5);
        const back = readWav(writeWav([left, left], 48_000));
        expect(back).toMatchObject({ channels: 2, rate: 48_000, frames: 480, format: 3 });
        expect(typeof back !== 'string' && back.at(15)).toBeCloseTo(left[15]!, 6);
    });

    it('says why a file is not one it plays', () => {
        expect(readWav(new TextEncoder().encode('ID3 not a wav'))).toBe('not a WAV file');
        const eight = writeWav([new Float32Array(4)], 8000);
        new DataView(eight.buffer).setUint16(20, 1, true);
        new DataView(eight.buffer).setUint16(34, 8, true);
        expect(readWav(eight)).toMatch(/8-bit samples/);
    });
});
