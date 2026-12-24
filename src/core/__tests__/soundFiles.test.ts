import { describe, expect, it, vi } from 'vitest';
import { writeWav } from '../coreSamples';
import { playerReads, soundLength } from '../soundFiles';

const bytes = (...parts: Array<string | number[]>) => Uint8Array.from(parts.flatMap((part) => (typeof part === 'string' ? [...part].map((c) => c.charCodeAt(0)) : part)));

describe('what a player reads as it is', () => {
    it('knows each kind of file by its first bytes', () => {
        expect(playerReads(writeWav([new Float32Array(4)], 48_000))).toBe(true);
        expect(playerReads(bytes('FORM', [0, 0, 0, 0], 'AIFF'))).toBe(true);
        expect(playerReads(bytes('fLaC'))).toBe(true);
        expect(playerReads(bytes('ID3', [4, 0]))).toBe(true);
        expect(playerReads(bytes([0xff, 0xfb, 0x90, 0]))).toBe(true);
        expect(playerReads(bytes([0, 0, 0, 32], 'ftypM4A '))).toBe(true);
        expect(playerReads(bytes('OggS', Array(24).fill(0), '\x01vorbis'))).toBe(true);
        expect(playerReads(bytes('OggS', Array(24).fill(0), 'OpusHead'))).toBe(true);
        expect(playerReads(bytes([0xff, 0xf1, 0x50, 0x80]))).toBe(true);
        expect(playerReads(bytes('caff', [0, 1]))).toBe(true);
    });
    it('leaves WebM and what is no sound to the browser', () => {
        expect(playerReads(bytes([0x1a, 0x45, 0xdf, 0xa3]))).toBe(false);
        expect(playerReads(bytes('hello'))).toBe(false);
        expect(playerReads(new Uint8Array())).toBe(false);
    });
});

describe('how long a file says it is', () => {
    it('reads a WAV and a FLAC from their heads', async () => {
        expect(await soundLength(writeWav([new Float32Array(72_000), new Float32Array(72_000)], 48_000))).toBe(1.5);
        // STREAMINFO: 44,100 Hz, two channels, 16 bits, 441,000 frames.
        const flac = bytes('fLaC', [0, 0, 0, 34], Array(10).fill(0), [0x0a, 0xc4, 0x42, 0xf0, 0x00, 0x06, 0xba, 0xa8]);
        expect(await soundLength(flac)).toBe(10);
    });
    it('says nothing of a file that says nothing, where no browser can', async () => {
        vi.stubGlobal('Audio', undefined);
        expect(await soundLength(bytes('hello'))).toBeNull();
        vi.unstubAllGlobals();
    });
});
