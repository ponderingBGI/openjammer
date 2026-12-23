import { describe, expect, it } from 'vitest';
import { bandPath, LoopMemory, PARTS } from '../loopMemory';

const at = (state: number, layers: number, position: number, seconds: number) => ({ state, layers, position, seconds });

describe('what a looper\'s rings show', () => {
    it('keeps how loud the first take was, all the way round', () => {
        const memory = new LoopMemory();
        for (let t = 0; t <= 100; t++) memory.see(at(2, 0, 0, t / 100), t < 50 ? 1 : 0);
        memory.see(at(3, 1, 0, 1), 0);
        const [first] = memory.layers;
        expect(first![10]).toBe(1);
        expect(first![PARTS - 10]).toBe(0);
        expect(memory.take).toBeNull();
    });

    it('keeps a layer from where it began, and leaves out what was not recorded', () => {
        const memory = new LoopMemory();
        memory.see(at(3, 1, 0, 2), 0);
        for (let p = 50; p <= 75; p++) memory.see(at(4, 1, p / 100, 2), 0.5);
        memory.see(at(3, 2, 0.76, 2), 0);
        const layer = memory.layers[1]!;
        expect(layer[Math.floor(0.6 * PARTS)]).toBe(0.5);
        expect(layer[Math.floor(0.2 * PARTS)]).toBeNaN();
    });

    it('goes over the end of the loop', () => {
        const memory = new LoopMemory();
        memory.see(at(3, 1, 0.9, 2), 0);
        for (const p of [0.9, 0.95, 0.02, 0.05]) memory.see(at(4, 1, p, 2), 0.5);
        expect(memory.take![0]).toBe(0.5);
        expect(memory.take![PARTS - 1]).toBe(0.5);
        expect(memory.take![Math.floor(PARTS / 2)]).toBeNaN();
    });

    it('knows a layer nobody saw recorded only as a layer, and lets go of what undo took', () => {
        const memory = new LoopMemory();
        memory.see(at(3, 3, 0, 2), 0);
        expect(memory.layers).toEqual([null, null, null]);
        memory.see(at(3, 1, 0, 2), 0);
        expect(memory.layers).toHaveLength(1);
        memory.see(at(0, 0, 0, 0), 0);
        expect(memory.layers).toHaveLength(0);
    });

    it('draws a band with a hole, or an arc', () => {
        expect(bandPath(null, 50, 5).match(/Z/g)).toHaveLength(2);
        const arc = new Float32Array(PARTS).fill(Number.NaN);
        arc.fill(1, 10, 20);
        expect(bandPath(arc, 50, 5).match(/Z/g)).toHaveLength(1);
        expect(bandPath(new Float32Array(PARTS), 50, 5)).not.toContain('NaN');
    });
});
