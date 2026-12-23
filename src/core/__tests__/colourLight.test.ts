import { describe, expect, it } from 'vitest';
import { colourOfHex, cssOfColour, hexOfColour } from '../colourLight';

describe('a colour of the core on a screen', () => {
    it('is the colour that was picked', () => {
        for (const hex of ['#000000', '#ffffff', '#ff4014', '#0a0b0c', '#808080']) expect(hexOfColour(colourOfHex(hex, 1))).toBe(hex);
        expect(colourOfHex('#808080', 0.5).map((n) => Number(n.toFixed(3)))).toEqual([0.216, 0.216, 0.216, 0.5]);
    });

    it('is shown as light, whole', () => {
        expect(cssOfColour('1,0.25,0,0.5')).toBe('rgb(255 137 0 / 0.5)');
        expect(cssOfColour('2,-1,0')).toBe('rgb(255 0 0 / 1)');
        expect(cssOfColour('red')).toBeUndefined();
        expect(cssOfColour(undefined)).toBeUndefined();
    });
});
