import { describe, expect, it } from 'vitest';
import type { ShelfRow } from '../../Library/shelf';
import { soundAsked, soundWords } from '../soundWords';

const row = (name: string, more: Partial<ShelfRow> = {}): ShelfRow => ({ id: name, name, tags: [], groups: [], keys: new Set(), found: name.toLowerCase(), ...more });
const all = [
    row('Break', { seconds: 8, bpm: 120, key: 'Am' }), row('Shaker_loop', { seconds: 3 }), row('Kick', { seconds: 0.4 }),
    row('Vocal', { seconds: 7.3, bpm: 118, key: 'C' }), row('A song', { seconds: 200, bpm: 121, key: 'Am' }),
];
const found = (words: string) => all.filter((one) => soundAsked(words).asks?.(one) ?? true).map(({ name }) => name);

describe('what a sound is asked to be', () => {
    it('is said among the other words', () => {
        expect(soundAsked('drum loops 120 bpm in am').words).toBe('drum');
        expect(soundAsked('in the air')).toEqual({ words: 'in the air', asks: undefined });
        expect(soundAsked('loop')).toEqual({ words: 'loop', asks: undefined });
    });
    it('is a loop, one hit, a tempo, a key', () => {
        expect(found('loops')).toEqual(['Break', 'Shaker_loop']);
        expect(found('single hits')).toEqual(['Kick']);
        expect(found('120 bpm')).toEqual(['Break', 'Vocal', 'A song']);
        expect(found('loops in am')).toEqual(['Break']);
    });
    it('is offered where it makes the list shorter, and stands there while it is said', () => {
        const names = (said: string, shown = all) => soundWords(shown, said, { tempo: 119.8, key: 'Am' }).map(({ name, says, pressed }) => `${pressed ? '*' : ''}${name}: ${says}`);
        expect(names('')).toEqual(['Loops: loops', 'Single hits: single hits', 'Song’s tempo: 120 bpm', 'Song’s key: in am']);
        expect(names('loops', all.slice(0, 2))).toEqual(['*Loops: loops', 'Song’s tempo: 120 bpm', 'Song’s key: in am']);
        expect(names('', all.slice(2, 3))).toEqual([]);
        // Underscore boundaries match "loop"/"loops" without matching substrings like "blooper" or "loop1".
        const edgeRows = [
            row('my_loop_01'),
            row('loops_pack'),
            row('blooper'),
            row('loop1'),
        ];
        expect(edgeRows.filter((r) => soundAsked('loops').asks!(r)).map(({ name }) => name)).toEqual(['my_loop_01', 'loops_pack']);
        // Out-of-range tempo (1 digit) is not offered, matching soundAsked().
        expect(soundWords(all, '', { tempo: 5 }).map(({ says }) => says)).toEqual(['loops', 'single hits']);
    });
});
