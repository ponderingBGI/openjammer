/** Where every card stands once the canvas is tidied: in the order of the sound, and as large as the window can show them all. */

import { describe, expect, it } from 'vitest';
import { inBlocks } from '../blocks';
import type { CardBox } from '../spawnPlacement';

const SIZE = { width: 240, height: 160 };
const WINDOW = { width: 1500, height: 800 };
const laid = (ids: string[], wires: string[], view = WINDOW, sizeOf = (_id: string) => SIZE) =>
    inBlocks(ids, wires.map((wire) => { const [from, to] = wire.split('>') as [string, string]; return { from, to }; }), sizeOf, view);
const meet = (a: CardBox, b: CardBox) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const noneMeet = (all: Map<string, CardBox>) => {
    const boxes = [...all.values()];
    return boxes.every((one, i) => boxes.slice(i + 1).every((other) => !meet(one, other)));
};
/** From how much further away than life size all of it is seen in the window. */
const away = (all: Map<string, CardBox>, view = WINDOW) => {
    const boxes = [...all.values()];
    return Math.max(1, Math.max(...boxes.map(({ x, width }) => x + width)) / view.width, Math.max(...boxes.map(({ y, height }) => y + height)) / view.height);
};
/** `rows` instruments, each with two effects, that end in one mixer and a speaker. */
const song = (rows: number) => {
    const all = Array.from({ length: rows }, (_, i) => i);
    return {
        ids: ['out', 'mix', ...all.flatMap((i) => [`echo${i}`, `play${i}`, `tone${i}`])],
        wires: ['mix>out', ...all.flatMap((i) => [`play${i}>tone${i}`, `tone${i}>echo${i}`, `echo${i}>mix`])],
    };
};

describe('a canvas laid out anew', () => {
    it('is empty where there is nothing', () => {
        expect(laid([], []).size).toBe(0);
    });

    it('stands in the order of the sound, a row for each that goes to the same card', () => {
        const at = laid(['out', 'b', 'a', 'a2'], ['a>a2', 'a2>out', 'b>out']);
        expect(at.get('a')!.x).toBeLessThan(at.get('a2')!.x);
        expect(at.get('a2')!.x).toBeLessThan(at.get('out')!.x);
        expect(at.get('a')!.y).toBe(at.get('a2')!.y);
        // What was named first is above, and what ends in one card ends in one column.
        expect(at.get('b')!.y).toBeLessThan(at.get('a')!.y);
        expect(at.get('b')!.x).toBe(at.get('a2')!.x);
        expect(noneMeet(at)).toBe(true);
    });

    it('goes on in another column where one strip would be seen from far away', () => {
        const { ids, wires } = song(36);
        const at = laid(ids, wires);
        const strip = laid(ids, wires, { width: 1, height: 1e6 });
        expect([at.size, strip.size]).toEqual([ids.length, ids.length]);
        expect(away(strip) / away(at)).toBeGreaterThan(3);
        expect(noneMeet(at)).toBe(true);
        // Nothing runs back: all that a card hears stands before it.
        for (const wire of wires) {
            const [from, to] = wire.split('>') as [string, string];
            expect(at.get(from)!.x + SIZE.width).toBeLessThan(at.get(to)!.x);
        }
    });

    it('fits the window it is seen in: a high one gets fewer columns', () => {
        const { ids, wires } = song(24);
        const columns = (view: typeof WINDOW) => new Set([...laid(ids, wires, view)].filter(([id]) => id.startsWith('play')).map(([, { x }]) => x)).size;
        expect(columns({ width: 800, height: 1500 })).toBeLessThan(columns(WINDOW));
    });

    it('stays one column while all of it is in sight', () => {
        const at = laid(['a', 'b', 'c'], []);
        expect(new Set([...at.values()].map(({ x }) => x)).size).toBe(1);
    });

    it('ends with cards that wait for nothing, each once, where cables go round', () => {
        const at = laid(['a', 'b', 'c'], ['a>b', 'b>c', 'c>a', 'a>a']);
        expect([...at.keys()].sort()).toEqual(['a', 'b', 'c']);
        expect(noneMeet(at)).toBe(true);
    });

    it('has what is wired to nothing last', () => {
        const at = laid(['lone', 'a', 'out'], ['a>out']);
        expect(at.get('lone')!.y).toBeGreaterThan(at.get('a')!.y + SIZE.height);
    });

    it('leaves room for large cards beside small ones', () => {
        const { ids, wires } = song(12);
        const at = laid(ids, wires, WINDOW, (id) => (id.startsWith('tone') ? { width: 520, height: 420 } : SIZE));
        expect(noneMeet(at)).toBe(true);
    });
});
