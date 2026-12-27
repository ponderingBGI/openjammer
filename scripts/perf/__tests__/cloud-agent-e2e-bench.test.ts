import { describe, expect, it } from 'vitest';
import { analyzeCloudWav, buildVoiceAuthorLines, parsePositiveIntList } from '../cloud-agent-e2e-bench';

function makeFloat32Wav(samples: readonly number[], sampleRate = 48_000): Buffer {
    const dataBytes = samples.length * 4;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(3, 20); // IEEE float
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 4, 28);
    buf.writeUInt16LE(4, 32);
    buf.writeUInt16LE(32, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);
    for (let i = 0; i < samples.length; i++) buf.writeFloatLE(samples[i]!, 44 + i * 4);
    return buf;
}

describe('perf/cloud-agent-e2e-bench helpers', () => {
    it('buildVoiceAuthorLines emits exact node/wire edit batch deterministically', () => {
        const a = buildVoiceAuthorLines(4);
        const b = buildVoiceAuthorLines(4);
        expect(a.lines).toEqual(b.lines);
        expect(a.expectedNodes).toBe(17);
        expect(a.lines.at(-1)).toBe('wire m3.audio -> master.audio');
    });

    it('analyzeCloudWav detects silence, valid signal, and non-finite float32 samples', () => {
        const silent = analyzeCloudWav(makeFloat32Wav(new Array(128).fill(0)));
        expect(silent.nonSilent).toBe(false);
        expect(silent.nonFiniteSamples).toBe(0);

        const sine = Array.from({ length: 256 }, (_, i) => 0.25 * Math.sin((2 * Math.PI * 440 * i) / 48_000));
        const ok = analyzeCloudWav(makeFloat32Wav(sine));
        expect(ok.nonSilent).toBe(true);
        expect(ok.nonFiniteSamples).toBe(0);
        expect(ok.peakDb).toBeGreaterThan(-13);
        expect(ok.peakDb).toBeLessThan(-11);

        const bad = analyzeCloudWav(makeFloat32Wav([0.1, Number.NaN, Number.POSITIVE_INFINITY, -0.1]));
        expect(bad.nonFiniteSamples).toBe(2);
    });

    it('parsePositiveIntList rejects non-positive and malformed inputs', () => {
        expect(parsePositiveIntList('4, 16, 32', '--voices')).toEqual([4, 16, 32]);
        expect(() => parsePositiveIntList('0,4', '--voices')).toThrow();
        expect(() => parsePositiveIntList('abc', '--voices')).toThrow();
    });
});
