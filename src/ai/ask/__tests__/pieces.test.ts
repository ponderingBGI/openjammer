import { expect, it } from 'vitest';
import { piecesSaid } from '../pieces';

it('says each piece by its key, what is strong in it and when it begins', () => {
    // A kick, a hat and a snare, half a second each, and then nothing.
    const bands = new Uint8Array(300 * 3);
    bands.set([250, 60, 40], 0);
    bands.set([0, 20, 90], 75 * 3);
    bands.set([60, 200, 80], 150 * 3);
    const song = { seconds: 2, bpm: 120, first: 0, key: null, loud: -14, peak: 1, bands, hits: [] };
    expect(piecesSaid(song, new Map([['slices', '4']]))).toBe('36 low 0.00, 37 high 0.50, 38 mid 1.00, 39 silent 1.50');
    expect(piecesSaid(song, new Map([['slices', '8'], ['first', '60'], ['hits', '"1"']]))).toBe('60 low 0.00, 61 mid 1.00');
    expect(piecesSaid(song, new Map([['slices', '2'], ['even', '1'], ['hits', '"0.5"']]))).toBe('36 low 0.00, 37 mid 1.00');
});
