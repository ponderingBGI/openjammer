/** A part made loose is read as it was before. */

import { describe, expect, it } from 'vitest';
import { loosened, swung } from '../../../song/feel';
import { timebase } from '../../../song/time';
import { straightened } from '../straight';

const tb = timebase({ ppq: 960, tempoBpm: 120 });
const BAR = 3840;
const PARTS = {
    quarters: [0, 960, 1920, 2880],
    'eighths': [0, 480, 960, 1440, 1920, 2400, 2880, 3360],
    'off the beat': [0, 720, 1440, 1920, 2640, 3120],
    'sixteenths and triplets': [0, 480, 960, 1200, 1440, 1920, 2240, 2560, 2880, 3360],
};

describe('a part played by a hand', () => {
    const cases = Object.keys(PARTS).flatMap((part) => [4, 8, 12].flatMap((ms) => [50, 58].map((swing) => [part, ms, swing] as const)));
    it.each(cases)('%s, %i ms loose, swing %i, is read as it is meant', (part, ms, swing) => {
        const starts = PARTS[part as keyof typeof PARTS];
        const meant = Array.from({ length: 8 }, (_, bar) => starts.map((at, i) => ({ tick: bar * BAR + at, end: bar * BAR + (starts[i + 1] ?? BAR), key: 60 + ((i * 5 + bar) % 12) }))).flat();
        const late = (tick: number) => (swing === 50 ? tick : swung(tick, 480, swing / 100));
        const played = loosened(meant.map(({ tick, end, key }) => ({ at: late(tick), durTick: late(end) - late(tick), pitch: key, vel: 80 })), { ticks: ms * 1.92, hard: ms, from: 0 });
        const read = straightened(tb, played.map(({ at, durTick, pitch, vel }) => ({ tick: at, end: at + durTick, key: pitch, vel })), false)!;
        expect(read.notes.map(({ tick, end, key }) => ({ tick, end, key }))).toEqual(meant);
        expect(read.off).toBeLessThanOrEqual(ms * 1.92 + 6);
        // Quarters have nothing between them that could swing.
        expect(read.swing?.share).toBe(swing === 50 || part === 'quarters' ? undefined : swing / 100);
    });

    it('is not what was written straight, whatever its lengths, or with a plain swing', () => {
        const row = (ticks: number[]) => ticks.map((tick, i) => ({ tick, end: tick + (ticks[i + 1] ?? tick + 100) - tick, key: 60, vel: 96 }));
        expect(straightened(tb, row([0, 96, 320, 640, 960, 1080, 1100, 1920]), false)).toBeNull();
        expect(straightened(tb, row(PARTS.eighths.map((tick) => swung(tick, 480, 0.57))), false)).toBeNull();
    });

    it('leaves a bar that was written anew as it is, in a part that swings and is loose', () => {
        const all = Array.from({ length: 8 }, (_, bar) => PARTS.eighths.map((at) => bar * BAR + at)).flat();
        const played = loosened(all.map((tick) => ({ at: swung(tick, 480, 0.6), durTick: 400, pitch: 42, vel: 80 })), { ticks: 15, hard: 8, from: 0 })
            .map(({ at, durTick, pitch, vel }) => ({ tick: at, end: at + durTick, key: pitch, vel })).filter(({ tick }) => tick < 4 * BAR - 60 || tick >= 5 * BAR - 60);
        const anew = PARTS.eighths.map((at, i) => ({ tick: 4 * BAR + at, end: 4 * BAR + at + 480, key: 42, vel: i < 4 ? 60 : 90 }));
        const read = straightened(tb, [...played, ...anew], true)!;
        expect(read.notes.filter(({ tick }) => tick >= 4 * BAR && tick < 5 * BAR)).toEqual(anew);
        expect(read.notes.map(({ tick }) => tick)).toEqual(all);
        expect(read.swing).toEqual({ share: 0.6, step: 0.5 });
    });
});
