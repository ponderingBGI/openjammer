import { describe, expect, test } from 'vitest';
import type { Step } from '../../../steps/recipe';
import { spotsOf, when } from '../spots';

const NOON = new Date(2026, 11, 24, 12).getTime();
const MINUTE = 60_000;
const step = (id: number, lines: string[], more: Partial<Step> = {}): Step => ({ id, t: NOON + id * 1000, says: '', lines, ...more }) as Step;

describe('where the steps stand on the line', () => {
    test('the start comes first, and what the app does by itself is not on it', () => {
        const { spots } = spotsOf([step(1, ['node a audio.gain']), step(2, ['set a.gain 1'], { quiet: true }), step(3, ['del a'])], undefined, NOON);
        expect(spots.map(({ id, about }) => [id, about.kind])).toEqual([[0, 'song'], [1, 'add'], [3, 'delete']]);
        for (const [n, spot] of spots.slice(1).entries()) expect(spot.x).toBeGreaterThanOrEqual(spots[n]!.x + spots[n]!.width);
    });

    test('a step that only moved a card is a thin mark, unless it has a name', () => {
        const move = ['layout node a place x=1 y=2'];
        const { spots } = spotsOf([step(1, move), step(2, move, { name: 'Tidy' })], undefined, NOON);
        expect(spots[1]!.width).toBeLessThan(spots[2]!.width);
        expect(spots[2]!.words).toMatchObject({ text: 'Tidy', name: true });
    });

    test('the time is said where the line goes on after a rest, and no two words cover each other', () => {
        const at = (minutes: number) => ({ t: NOON + minutes * MINUTE });
        const lines = ['set a.gain 1'];
        const { spots, width } = spotsOf([step(1, lines, at(0)), step(2, lines, at(1)), step(3, lines, { ...at(20), name: 'A name that is much longer than a step is wide' }), step(4, lines, at(40)), step(5, lines, at(5))], undefined, NOON);
        expect(spots.map(({ words }) => words?.text)).toEqual([undefined, when(NOON, NOON), undefined, 'A name that is much longer than a step is wide', when(NOON + 40 * MINUTE, NOON), undefined]);
        expect(spots[4]!.x - spots[3]!.x).toBeGreaterThan(46 * 6);
        expect(width).toBeGreaterThanOrEqual(spots[5]!.x + spots[5]!.width);
    });

    test('another day is said with its date, another year with its year', () => {
        expect(when(NOON, NOON + 24 * 60 * MINUTE)).toContain('24');
        expect(when(NOON, NOON + 24 * 60 * MINUTE)).not.toContain('2026');
        expect(when(NOON, NOON + 30 * 24 * 60 * MINUTE)).toContain('2026');
    });
});
