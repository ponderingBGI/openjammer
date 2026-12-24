import { describe, expect, it } from 'vitest';
import { keyAsked, readKey } from '../songKeys';

describe('the key of a song', () => {
    it('is read however a file says it', () => {
        for (const words of ['Am', 'a minor', 'Amin', '8A', '08A', '1m', 'A min']) expect(readKey(words), words).toBe('Am');
        for (const words of ['Db', 'C#', 'Dbmaj', 'D♭ major', '3B', '8d', 'C sharp major']) expect(readKey(words), words).toBe('Db');
        expect(['Abm', 'D#m', 'A#m', 'Cb', '12A', '12B', '1A', '1B'].map(readKey)).toEqual(['G#m', 'Ebm', 'Bbm', 'B', 'C#m', 'E', 'G#m', 'B']);
        for (const words of ['', 'o', 'H', '13A', '0A', 'All', 'Dance', 'Amy']) expect(readKey(words), words).toBeUndefined();
    });

    it('is asked for by its name as it is written, or by its place on the wheel', () => {
        expect(['Am', 'F#m', 'Bb', '8a', '10B'].map(keyAsked)).toEqual(['Am', 'F#m', 'Bb', 'Am', 'D']);
        for (const word of ['am', 'a', 'A', 'C', 'Dm7', '808', 'bb', '120-126']) expect(keyAsked(word), word).toBeUndefined();
    });
});
