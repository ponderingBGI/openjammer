import { describe, expect, it } from 'vitest';
import { COLUMN, GRID, keyAt, lengthAt, passed, stepAt, viewOf, yOf } from '../steps';

describe('what is drawn of the keys', () => {
    it('is two octaves with every note in them', () => {
        expect(viewOf([57, 67])).toEqual({ low: 48, span: 24 });
        expect(viewOf([59, 80])).toEqual({ low: 56, span: 24 });
        expect(viewOf([])).toEqual({ low: 60, span: 24 });
        expect(viewOf([127])).toEqual({ low: 103, span: 24 });
    });

    it('stays where it is while the notes fit, goes no further than it must, and widens for notes far apart', () => {
        const was = viewOf([57, 67]);
        expect(viewOf([50, 72], was)).toBe(was);
        expect(viewOf([57, 75], was)).toEqual({ low: 51, span: 24 });
        expect(viewOf([45, 60], was)).toEqual({ low: 45, span: 24 });
        expect(viewOf([48, 84], was)).toEqual({ low: 48, span: 36 });
    });

    it('has a key where it is drawn, and goes on past the edges as far as there are keys', () => {
        const view = viewOf([57, 67]);
        for (let key = view.low; key <= view.low + view.span; key++) expect(keyAt(yOf(key, view), view)).toBe(key);
        expect(keyAt(-10, view)).toBe(74);
        expect(keyAt(-10_000, view)).toBe(127);
        expect(keyAt(GRID + 10_000, view)).toBe(0);
    });
});

describe('the hand', () => {
    it('is at a step and at a length, also past the sides', () => {
        expect([-5, 0, COLUMN, 8 * COLUMN + 5].map(stepAt)).toEqual([0, 0, 1, 7]);
        expect([-5, COLUMN * 3.4, COLUMN * 3.6, 999].map(lengthAt)).toEqual([1, 3, 4, 8]);
    });

    it('leaves no step out however quick it is, each at the height it was there', () => {
        const middle = (step: number) => (step + 0.5) * COLUMN;
        expect(passed([middle(1), 10], [middle(1) + 3, 20])).toEqual([[1, 20]]);
        const way = passed([middle(1), 0], [middle(4), 30]);
        expect(way.map(([step]) => step)).toEqual([2, 3, 4]);
        [10, 20, 30].forEach((y, i) => expect(way[i]![1]).toBeCloseTo(y));
        expect(passed([middle(3), 0], [middle(1), 20]).map(([step]) => step)).toEqual([2, 1]);
    });
});
