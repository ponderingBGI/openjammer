/** A note is drawn where it was bent to. */

import { describe, expect, it } from 'vitest';
import type { ArrangementClip, MidiSource } from '../../../song/types';
import { paintClipCanvas } from '../clipPaint';

const clip: ArrangementClip = { id: 'c', sourceId: 's', startTick: 0, lengthTick: 400 };
const source: MidiSource = { id: 's', kind: 'midi', name: 's', lengthTick: 400, notes: [{ tick: 100, durTick: 200, pitch: 60, vel: 100 }] };

/** The lines and the boxes a clip is painted with, 400 pixels wide. */
function painted(what: MidiSource) {
    const boxes: number[][] = [];
    const line: [x: number, y: number][] = [];
    const point = (x: number, y: number) => line.push([x, y]);
    const context = { setTransform() {}, beginPath() {}, stroke() {}, moveTo: point, lineTo: point, fillRect: (...box: number[]) => boxes.push(box) };
    const canvas = document.createElement('canvas');
    canvas.getContext = (() => context) as unknown as typeof canvas.getContext;
    paintClipCanvas(canvas, what, clip, 400, 100, { lo: 50, hi: 70 });
    return { boxes, line };
}

describe('a clip of notes', () => {
    it('is boxes when nothing was bent', () => {
        const { boxes, line } = painted(source);
        expect(boxes.map(([left, , wide]) => [left, wide])).toEqual([[100, 200]]);
        expect(line).toEqual([]);
    });

    it('goes up with the pitch strip, and quivers with the mod strip', () => {
        const { boxes, line } = painted({ ...source, bend: [{ tick: 100, value: 0 }, { tick: 300, value: 1 }] });
        expect(boxes).toEqual([]);
        expect([line[0]![0], line.at(-1)![0]]).toEqual([100, 300]);
        expect(line.every(([, y], i) => i === 0 || y < line[i - 1]![1])).toBe(true);
        const turns = painted({ ...source, wheel: [{ tick: 0, value: 1 }] }).line.map(([, y]) => y);
        expect(Math.max(...turns) - Math.min(...turns)).toBeGreaterThan(0.5);
        expect(turns.at(0)).not.toBe(turns.at(2));
    });
});
