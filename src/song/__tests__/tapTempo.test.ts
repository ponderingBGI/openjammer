import { expect, it } from 'vitest';
import { tapped } from '../tapTempo';

/** The tempo after each of these gaps, from a time of its own. */
let now = 0;
const tap = (...gaps: number[]) => {
    now += 10_000;
    return [tapped(now), ...gaps.map((gap) => tapped(now += gap))];
};

it('is the tempo from the fourth tap on, and truer with each', () => {
    expect(tap(500, 500, 500)).toEqual([undefined, undefined, undefined, 120]);
    // An unsteady hand at 128.
    expect(tap(460, 478, 470, 462, 474, 468).slice(3)).toEqual([128, 128, 128, 128]);
});

it('begins again after a pause, and with another tempo', () => {
    expect(tap(500, 500, 500, 2500, 400, 400, 400)).toEqual([undefined, undefined, undefined, 120, undefined, undefined, undefined, 150]);
    expect(tap(600, 600, 600, 300, 300, 300, 300).at(-1)).toBe(200);
});
