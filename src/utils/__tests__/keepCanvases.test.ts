import { expect, it } from 'vitest';
import { keepCanvases } from '../keepCanvases';

function asked(linuxApp: boolean) {
    const calls: unknown[][] = [];
    class Canvas { getContext(...args: unknown[]) { calls.push(args); return null; } }
    keepCanvases(Canvas as unknown as typeof HTMLCanvasElement, linuxApp);
    const canvas = new Canvas();
    canvas.getContext('2d');
    canvas.getContext('2d', { alpha: false });
    canvas.getContext('webgl2', { antialias: false });
    return calls;
}

it('keeps flat canvases in plain memory in the Linux app, and leaves the others alone', () => {
    expect(asked(true)).toEqual([
        ['2d', { willReadFrequently: true }],
        ['2d', { willReadFrequently: true, alpha: false }],
        ['webgl2', { antialias: false }],
    ]);
});

it('changes nothing anywhere else', () => {
    expect(asked(false)).toEqual([['2d'], ['2d', { alpha: false }], ['webgl2', { antialias: false }]]);
});
