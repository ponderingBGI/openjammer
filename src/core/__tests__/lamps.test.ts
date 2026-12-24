import { describe, expect, it } from 'vitest';
import { lampColours } from '../lamps';

describe('lampColours', () => {
    const picture = (width: number, height: number, pixels: number[][]) => ({ width, height, rgba: new Uint8ClampedArray(pixels.flat()) });

    it('gives each pixel across a lamp, as bright as the level', () => {
        const two = picture(2, 1, [[200, 100, 50, 255], [0, 10, 20, 255]]);
        expect(lampColours(two, 0, 1)).toEqual(['rgb(200 100 50)', 'rgb(0 10 20)']);
        expect(lampColours(two, 0, 0.5)).toEqual(['rgb(100 50 25)', 'rgb(0 5 10)']);
    });

    it('shares out a wide picture, where what is seen through is dark', () => {
        const wide = picture(4, 2, [[255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 255], [0, 0, 255, 255], [255, 0, 0, 255], [255, 0, 0, 255], [0, 0, 255, 0], [0, 0, 255, 0]]);
        expect(lampColours(wide, 2, 1)).toEqual(['rgb(255 0 0)', 'rgb(0 0 128)']);
        // More lamps than pixels: neighbours have the same.
        expect(lampColours(picture(1, 1, [[9, 9, 9, 255]]), 3, 1)).toEqual(Array(3).fill('rgb(9 9 9)'));
    });
});
