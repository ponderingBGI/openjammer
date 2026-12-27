import { describe, expect, it } from 'vitest';
import { computeFrameStats, type TraceEvent } from '../../../e2e/perf/tracing';
import { analyzeWavBuffer, buildHeadlessPatch } from '../headless-song-bench';

function makePcm16Wav(samples: readonly number[], sampleRate = 48_000): Buffer {
    const dataBytes = samples.length * 2;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20); // PCM
    buf.writeUInt16LE(1, 22); // mono
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);
    for (let i = 0; i < samples.length; i++) {
        buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32_767), 44 + i * 2);
    }
    return buf;
}

describe('e2e/perf/tracing computeFrameStats', () => {
    it('computes p50, p95, p99, fps, >16.6ms and >50ms frame counts', () => {
        // 10 intervals in microseconds: 8 frames at 16ms, 1 at 24ms, 1 at 65ms
        const deltasUs = [16_000, 16_000, 16_000, 16_000, 16_000, 16_000, 16_000, 16_000, 24_000, 65_000];
        let ts = 1_000_000;
        const events: TraceEvent[] = [{ name: 'DrawFrame', pid: 1, tid: 1, ts }];
        for (const d of deltasUs) {
            ts += d;
            events.push({ name: 'DrawFrame', pid: 1, tid: 1, ts });
        }
        const stats = computeFrameStats(events);
        expect(stats.marker).toBe('DrawFrame');
        expect(stats.frameCount).toBe(11);
        expect(stats.intervalCount).toBe(10);
        expect(stats.p50Ms).toBe(16);
        expect(stats.p95Ms).toBe(65);
        expect(stats.p99Ms).toBe(65);
        expect(stats.maxMs).toBe(65);
        expect(stats.framesOver16ms).toBe(2);
        expect(stats.framesOver50ms).toBe(1);
        expect(stats.fps).toBeGreaterThan(40);
        expect(stats.fps).toBeLessThan(60);
        expect(stats.droppedFrames).toBeGreaterThanOrEqual(3);
    });
});

describe('headless-song-bench helpers', () => {
    it('buildHeadlessPatch creates deterministic valid polyphonic graphs', () => {
        const a = buildHeadlessPatch(10);
        const b = buildHeadlessPatch(10);
        expect(a.text).toBe(b.text);
        expect(a.nodes).toBe(41);
        expect(a.wires).toBe(40);
        expect(a.text).toContain('node master audio.out');
        expect(a.text).toContain('wire m9.audio -> master.audio');
    });

    it('analyzeWavBuffer distinguishes silence from signal accurately', () => {
        const silence = analyzeWavBuffer(makePcm16Wav(new Array(480).fill(0)));
        expect(silence.nonSilent).toBe(false);
        expect(silence.rmsDb).toBeLessThanOrEqual(-100);

        const sine = Array.from({ length: 480 }, (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / 48_000));
        const signal = analyzeWavBuffer(makePcm16Wav(sine));
        expect(signal.nonSilent).toBe(true);
        expect(signal.peakDb).toBeGreaterThan(-7);
        expect(signal.peakDb).toBeLessThan(-5);
        expect(signal.rmsDb).toBeGreaterThan(-10);
        expect(signal.rmsDb).toBeLessThan(-8);
    });
});
