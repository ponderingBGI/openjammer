import { describe, expect, it } from 'vitest';
import { deskLayout, FOOT, NAME } from '../deskLayout';

const LAPTOP = { width: 1440, height: 900 };

describe('how the songs lie', () => {
    it('gives every sheet the shape of the window', () => {
        for (const view of [LAPTOP, { width: 1920, height: 1080 }, { width: 900, height: 1200 }]) {
            const { width, height } = deskLayout(5, view);
            expect(height / width).toBeCloseTo(view.height / view.width, 1);
        }
    });

    it('makes them as large as they can be with all of them in sight', () => {
        const sizes = [1, 2, 4, 6].map((count) => ({ count, ...deskLayout(count, LAPTOP) }));
        for (const { count, columns, height } of sizes) expect(Math.ceil(count / columns) * (height + NAME)).toBeLessThan(LAPTOP.height - FOOT);
        const widths = sizes.map(({ width }) => width);
        expect(widths).toEqual([...widths].sort((a, b) => b - a));
    });

    it('stops at a size one can still see something on, however many there are', () => {
        const { columns, width } = deskLayout(80, LAPTOP);
        expect(width).toBeGreaterThanOrEqual(236);
        expect(columns * width).toBeLessThan(LAPTOP.width);
    });

    it('stays inside a narrow window', () => {
        expect(deskLayout(3, { width: 390, height: 844 })).toMatchObject({ columns: 1, width: 246 });
    });
});
