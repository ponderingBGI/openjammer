import { expect, it } from 'vitest';
import { bandsOf, course, measured, mono, SILENT } from '../measure';

const RATE = 48_000;
const tone = (hz: number, level: number, seconds = 1) => Float32Array.from({ length: RATE * seconds }, (_, i) => level * Math.sin((2 * Math.PI * hz * i) / RATE));

it('tells in which range a sound lies', () => {
    expect(bandsOf(tone(100, 0.5), RATE)).toEqual([0, 100, 0, 0, 0, 0]);
    const high = tone(3_000, 0.5);
    const [, bass, , , highMid] = bandsOf(tone(100, 0.5).map((sample, i) => sample + high[i]!), RATE);
    expect(Math.abs(bass! - highMid!)).toBeLessThan(3);
});

it('says how loud it is, what is cut off, and that nothing is there', () => {
    const said = measured([tone(1_000, 0.5), tone(1_000, 0.5)], RATE);
    expect(said).toMatch(/^-6\.0 LUFS, peak -6\.0 dB; mid 100%$/);
    expect(measured([tone(1_000, 1.2)], RATE)).toContain('too loud and cut off');
    expect(measured([new Float32Array(RATE)], RATE)).toBe(SILENT);
});

it('says how it goes on from place to place', () => {
    const sound = new Float32Array(RATE * 3);
    sound.set(tone(500, 0.5), 0);
    sound.set(tone(500, 0.05), RATE);
    expect(course([sound], RATE, [0, 1, 2])).toBe('-9 -29 -inf');
    expect([...mono([Float32Array.of(1, 0), Float32Array.of(0, 0)])]).toEqual([0.5, 0]);
});
