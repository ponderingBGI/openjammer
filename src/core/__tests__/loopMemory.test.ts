import { describe, expect, it } from 'vitest';
import { alongLoop, barsPath, layersIn, LoopMemory, PARTS, spanOf } from '../loopMemory';

const at = (state: number, kept: number, position: number, seconds: number) => ({ state, kept, position, seconds });
const part = (along: number) => Math.floor(along * PARTS);

describe('what a looper\'s rows show', () => {
    it('grows the first take along its length, and keeps it as the first layer', () => {
        const memory = new LoopMemory();
        for (let t = 0; t <= 50; t++) memory.see(at(2, 0, 0, t / 100), 1);
        const half = memory.along(1);
        expect(half[part(0.25)]).toBe(1);
        expect(half[part(0.75)]).toBeNaN();
        for (let t = 51; t <= 100; t++) memory.see(at(2, 0, 0, t / 100), 0);
        memory.see(at(3, 1, 0, 1), 0);
        const first = memory.layers.get(1)!;
        expect(first[part(0.25)]).toBe(1);
        expect(first[part(0.75)]).toBe(0);
    });

    it('begins again with a first take in which nothing was played', () => {
        const memory = new LoopMemory();
        for (let t = 0; t <= 100; t++) memory.see(at(2, 0, 0, t / 100), 1);
        memory.see(at(2, 0, 0, 0.1), 0);
        memory.see(at(2, 0, 0, 0.2), 0);
        expect(memory.along(1)[part(0.9)]).toBeNaN();
    });

    it('keeps a layer from where it began, over the end of the loop, and leaves out what was not recorded', () => {
        const memory = new LoopMemory();
        memory.see(at(3, 1, 0.9, 2), 0);
        for (const p of [0.9, 0.95, 0.02, 0.05]) memory.see(at(4, 1, p, 2), 0.5);
        memory.see(at(3, 3, 0.06, 2), 0);
        const layer = memory.layers.get(2)!;
        expect(layer[0]).toBe(0.5);
        expect(layer[PARTS - 1]).toBe(0.5);
        expect(layer[part(0.5)]).toBeNaN();
    });

    it('keeps each round of recording that goes on', () => {
        const memory = new LoopMemory();
        for (let t = 0; t <= 100; t++) memory.see(at(2, 0, 0, t / 100), 1);
        for (let p = 0; p < 100; p++) memory.see(at(4, 1, p / 100, 1), 0.5);
        for (let p = 0; p < 50; p++) memory.see(at(4, 3, p / 100, 1), 0.2);
        expect(memory.layers.get(1)![part(0.5)]).toBe(1);
        expect(memory.layers.get(2)![part(0.5)]).toBe(0.5);
        expect(memory.take![part(0.2)]).toBeCloseTo(0.2);
    });

    it('knows a layer nobody saw recorded only as a layer, and one that comes back as it was', () => {
        const memory = new LoopMemory();
        memory.see(at(3, 0b101, 0, 2), 0);
        expect([...memory.layers]).toEqual([[1, null], [3, null]]);
        for (let p = 0; p < 50; p++) memory.see(at(4, 0b101, p / 100, 2), 0.5);
        memory.see(at(3, 0b111, 0.5, 2), 0);
        const seen = memory.layers.get(2);
        expect(seen).not.toBeNull();
        memory.see(at(3, 0b101, 0.6, 2), 0);
        memory.see(at(3, 0b111, 0.7, 2), 0);
        expect(memory.layers.get(2)).toBe(seen);
    });

    it('draws a stroke for each part there is', () => {
        expect(barsPath(null).match(/M/g)).toHaveLength(PARTS);
        const some = new Float32Array(PARTS).fill(Number.NaN);
        some.fill(1, 10, 20);
        expect(barsPath(some).match(/M/g)).toHaveLength(10);
        expect(barsPath(some)).not.toContain('NaN');
    });

    it('reads which layers there are, and how far a take of no length is drawn', () => {
        expect(layersIn(0b10000101)).toEqual([1, 3, 8]);
        expect([spanOf(3, 10), spanOf(10.2, 10), spanOf(3, 0), spanOf(9, 0), spanOf(40, 0)]).toEqual([10, 10.2, 8, 16, 64]);
    });

    it('lays a file along the loop: a click at its place, round again, and at another tempo when it says its beats', () => {
        const drawn = (frames: number, clicks: number[], seconds: number, beats?: number, tempo?: number) => {
            const file = { frames, rate: 1000, beats, at: (frame: number) => (clicks.some((click) => frame >= click && frame < click + 5) ? 1 : 0) };
            const parts = alongLoop(file, seconds, (level) => level, tempo);
            return [...parts.keys()].filter((i) => !Number.isNaN(parts[i]!));
        };
        // Two seconds in a loop of two, of four, and cut in one.
        expect(drawn(2000, [0, 1000], 2)).toEqual([0, 48]);
        expect(drawn(2000, [0, 1000], 4)).toEqual([0, 24, 48, 72]);
        expect(drawn(2000, [0, 1500], 1)).toEqual([0]);
        // Four beats at 120, in a loop of four and of eight beats at 90.
        const long = (60 / 90) * 4;
        expect(drawn(2000, [0, 1000], long, 4, 90)).toEqual([0, 48]);
        expect(drawn(2000, [0, 1000], 2 * long, 4, 90)).toEqual([0, 24, 48, 72]);
        // A song with no tempo has no beats for it.
        expect(drawn(2000, [0, 1000], 4, 4)).toEqual([0, 24, 48, 72]);
    });
});
