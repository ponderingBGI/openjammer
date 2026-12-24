import { describe, expect, it } from 'vitest';
import { levelFor } from '../autoGain';

const heard = (loud: number, level: number) => loud + 20 * Math.log10(level);

describe('the level a song is given', () => {
    it.each([[-6.1, 1.15], [-9.5, 1], [-13.9, 0.98]])('brings %d LUFS down to -14', (loud, peak) => {
        expect(heard(loud, levelFor({ loud, peak }))).toBeCloseTo(-14, 1);
    });

    it('brings a quiet song up as far as its peaks go', () => {
        expect(heard(-20, levelFor({ loud: -20, peak: 0.2 }))).toBeCloseTo(-14, 1);
        expect(levelFor({ loud: -20, peak: 0.7 }) * 0.7).toBeCloseTo(0.89, 2);
        expect(levelFor({ loud: -20, peak: 0.95 })).toBe(1);
    });

    it('leaves silence, and what the engine said nothing of', () => {
        expect(levelFor({ loud: -70, peak: 0 })).toBe(1);
        expect(levelFor({ loud: NaN, peak: NaN })).toBe(1);
    });
});
