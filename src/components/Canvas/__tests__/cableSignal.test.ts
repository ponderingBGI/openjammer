import { describe, expect, it } from 'vitest';
import { CableSignal, TRAVEL } from '../cableSignal';

const LENGTH = 300;
/** Where along the cable it is furthest out, and how far. */
function furthest(signal: CableSignal, now: number): { along: number; off: number } {
    let best = { along: 0, off: 0 };
    for (let i = 0; i <= 100; i++) {
        const off = signal.offset(i / 100, LENGTH, now);
        if (Math.abs(off) > Math.abs(best.off)) best = { along: i / 100, off };
    }
    return best;
}

const WAVE = Array.from({ length: 64 }, (_, i) => Math.sin((i / 64) * Math.PI * 4));

describe('CableSignal', () => {
    it('is still, and settled, when nothing was heard', () => {
        const signal = new CableSignal();
        expect(furthest(signal, 1).off).toBe(0);
        expect(signal.level(1)).toBe(0);
        expect(signal.out).toBe(false);
        expect(signal.settle(1)).toBe(true);
    });

    it('takes the shape of the sound it was given, from the source to the other end', () => {
        const signal = new CableSignal();
        signal.hear({ carries: 'sound', peak: 0, wave: [] }, 0);
        signal.hear({ carries: 'sound', peak: 0.5, wave: WAVE }, 1);
        // Half way through, the far half has heard nothing yet.
        expect(signal.offset(0.12, LENGTH, 1 + TRAVEL / 2)).not.toBe(0);
        expect(signal.offset(0.9, LENGTH, 1 + TRAVEL / 2)).toBe(0);
        expect(signal.settle(1 + TRAVEL / 2)).toBe(false);
        // Arrived, it is the wave itself, and it stands still until more is heard.
        const now = 1 + TRAVEL * 2;
        const peak = signal.offset(8 / 63, LENGTH, now);
        expect(signal.offset(24 / 63, LENGTH, now) / peak).toBeCloseTo(-1, 1);
        expect(signal.settle(now)).toBe(true);
        expect(signal.offset(8 / 63, LENGTH, now + 5)).toBe(peak);
        expect(signal.out).toBe(true);
    });

    it('swings further for a louder sound, and goes still behind the last of it', () => {
        const at = (peak: number) => {
            const signal = new CableSignal();
            signal.hear({ carries: 'sound', peak, wave: WAVE }, 0);
            return Math.abs(furthest(signal, 1).off);
        };
        expect(at(0.5)).toBeGreaterThan(at(0.05));
        const signal = new CableSignal();
        signal.hear({ carries: 'sound', peak: 0.5, wave: WAVE }, 0);
        signal.hear({ carries: 'sound', peak: 0, wave: [] }, 1);
        expect(signal.level(1)).toBe(0);
        expect(signal.offset(0.1, LENGTH, 1 + TRAVEL / 2)).toBe(0);
        expect(signal.offset(8.5 / 11, LENGTH, 1 + TRAVEL / 2)).not.toBe(0);
        signal.settle(2);
        expect(signal.out).toBe(false);
    });

    it('sends one bump down the cable for a note that began, and stays lit while a key is down', () => {
        const signal = new CableSignal();
        // What was played before anyone looked is not news.
        signal.hear({ carries: 'notes', count: 7, held: 0 }, 0);
        expect(signal.out).toBe(false);
        signal.hear({ carries: 'notes', count: 8, held: 1 }, 1);
        const early = furthest(signal, 1 + TRAVEL * 0.25);
        const late = furthest(signal, 1 + TRAVEL * 0.75);
        expect(early.along).toBeCloseTo(0.25, 1);
        expect(late.along).toBeCloseTo(0.75, 1);
        expect(late.off).toBeLessThan(-5);
        expect(signal.settle(2)).toBe(true);
        expect(signal.level(2)).toBe(0.5);
        expect(furthest(signal, 2).off).toBe(0);
        // The key let go is no note, and neither is a count that began anew.
        signal.hear({ carries: 'notes', count: 8, held: 0 }, 3);
        signal.hear({ carries: 'notes', count: 1, held: 0 }, 3.1);
        expect(signal.out).toBe(false);
        expect(signal.level(3.2)).toBe(0);
    });

    it('ripples when a value changes, more for a wider turn, and dies down', () => {
        const signal = new CableSignal();
        signal.hear({ carries: 'value', value: '0' }, 0);
        expect(signal.out).toBe(false);
        signal.hear({ carries: 'value', value: '1' }, 1);
        const wide = Math.abs(furthest(signal, 1.05).off);
        expect(wide).toBeGreaterThan(2);
        signal.settle(3);
        expect(signal.out).toBe(false);
        signal.hear({ carries: 'value', value: '0.99' }, 4);
        const narrow = Math.abs(furthest(signal, 4.05).off);
        expect(narrow).toBeGreaterThan(0);
        expect(narrow).toBeLessThan(wide / 2);
        // A text or a colour that changed is one whole ripple.
        const text = new CableSignal();
        text.hear({ carries: 'value', value: '"a"' }, 0);
        text.hear({ carries: 'value', value: '"b"' }, 1);
        expect(Math.abs(furthest(text, 1.05).off)).toBeCloseTo(wide);
    });

    it('has a level that does not fade, for a screen on which nothing may move', () => {
        const signal = new CableSignal();
        signal.hear({ carries: 'notes', count: 0, held: 0 }, 0);
        signal.hear({ carries: 'notes', count: 1, held: 1 }, 1);
        expect(signal.steadyLevel(1)).toBe(0.5);
        signal.hear({ carries: 'notes', count: 1, held: 0 }, 1.01);
        expect(signal.steadyLevel(1.02)).toBe(0);
        expect(signal.level(1.02)).toBeGreaterThan(0);
    });
});
