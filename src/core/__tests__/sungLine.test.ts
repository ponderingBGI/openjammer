import { expect, it } from 'vitest';
import { sungLine } from '../sungLine';

const SONG = '[Verse]\n[1] Hello\n\n[Chorus]\n[3][9.2] La la\nLa la\n[0:12.5] 99 red balloons';

it('finds the line that is sung by its words, without its marks', () => {
    expect(sungLine(SONG, 'Hello')).toBe(1);
    expect(sungLine(SONG, '99 red balloons')).toBe(6);
    expect([sungLine(SONG, ''), sungLine(SONG, 'Verse')]).toEqual([-1, -1]);
});

it('takes the nearest of equal lines on from the one before, and starts over after the last', () => {
    expect(sungLine(SONG, 'La la', 1)).toBe(4);
    expect(sungLine(SONG, 'La la', 5)).toBe(5);
    expect(sungLine(SONG, 'Hello', 6)).toBe(1);
});
