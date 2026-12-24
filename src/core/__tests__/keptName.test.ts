import { beforeEach, describe, expect, it as test } from 'vitest';
import { useCoreTransport } from '../coreTransport';
import { keptName, tempoOfBars } from '../keptName';

describe('the name of what was kept', () => {
    beforeEach(() => useCoreTransport.setState({ status: null }));

    test('says how many bars, and their tempo', () => {
        expect(keptName('4-bars.wav', 7.5, new Set())).toBe('4 bars 128');
        expect(keptName('1-bar.wav', 2, new Set())).toBe('1 bar 120');
        expect(keptName('phrase.wav', 3.2, new Set())).toBe('Phrase');
    });

    test('is numbered when it is taken', () => {
        expect(keptName('4-bars.wav', 7.5, new Set(['4 bars 128', '4 bars 128-2']))).toBe('4 bars 128-3');
        expect(keptName('phrase.wav', 3, new Set(['Phrase']))).toBe('Phrase 2');
    });

    test('takes the tempo from how long the bars are', () => {
        expect(tempoOfBars(2, 4)).toBe(120);
        expect(tempoOfBars(2, 3.0)).toBe(160);
    });
});
