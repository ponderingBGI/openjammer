import { describe, expect, it as test } from 'vitest';
import { Heard, parseHeard, POINT } from '../heard';
import { lastOf, spanOf, stretchAt, wave, wordsOf } from '../../components/Nodes/drawn/strip';
import { speakerOf } from '../keepHeard';
import { carryKept, whenKept } from '../keptDrag';
import { docFromLines } from '../protocol';

const points = (...peaks: number[]) => btoa(String.fromCharCode(...peaks));
const said = (more: Partial<Record<'from' | 'to' | 'phrase' | 'whole' | 'lines' | 'points', string>>) => {
    const words = { from: '0', to: '48000', phrase: '-', whole: '0', lines: '-', points: '0:', ...more };
    return parseHeard(`rate=48000 ${Object.entries(words).map(([name, value]) => `${name}=${value}`).join(' ')}`)!;
};
/** Bars of a second, the last begun half a second ago. */
const inBars = () => {
    const heard = new Heard();
    heard.take(said({ to: String(48_000 * 10.5), whole: '9', lines: Array.from({ length: 10 }, (_, i) => 48_000 * (i + 1)).join(','), phrase: '0-500000' }), 0);
    return heard;
};

describe('what a speaker played', () => {
    test('is read, and what is no answer is not', () => {
        expect(said({ phrase: '10-20', lines: '3,4', points: `2:${points(255, 0)}` })).toMatchObject({ rate: 48_000, phrase: [10, 20], lines: [3, 4], first: 2, peaks: Uint8Array.of(255, 0) });
        expect(parseHeard('rate=48000 from=0')).toBeNull();
    });

    test('is put together from what comes since', () => {
        const heard = new Heard();
        heard.take(said({ to: String(2 * POINT), lines: '100', points: `0:${points(255, 51)}` }), 0);
        heard.take(said({ to: String(3 * POINT), lines: '2100', points: `1:${points(102, 0)}` }), 400);
        expect(heard.lines).toEqual([100, 2100]);
        expect([heard.peak(0, POINT), heard.peak(POINT, 2 * POINT), heard.peak(2 * POINT, 3 * POINT)]).toEqual([1, 0.4, 0]);
        // A speaker that came anew counts anew.
        heard.take(said({ to: '512', points: `0:${points(51)}` }), 800);
        expect(heard.lines).toEqual([]);
        expect(heard.peak(0, 4 * POINT)).toBe(0.2);
    });

    test('goes on between two answers, and stands when the sound does', () => {
        const heard = new Heard();
        heard.take(said({ to: '48000' }), 1000);
        expect(heard.frameAt(1500)).toBe(72_000);
        heard.take(said({ to: '48000' }), 2000);
        expect(heard.frameAt(2500)).toBe(48_000);
    });
});

describe('a place on the strip', () => {
    const second = 48_000;
    test('takes the fewest bars that hold it', () => {
        const heard = inBars();
        const bars = (at: number) => stretchAt(heard, at * second)?.bars;
        expect([bars(10.4), bars(9.5), bars(8.5), bars(7.9), bars(6), bars(5), bars(1)]).toEqual([1, 1, 2, 4, 4, 8, 8]);
        expect(stretchAt(heard, 8.5 * second)).toEqual({ from: 8 * second, to: 10 * second, bars: 2 });
        expect(spanOf(heard)).toBe(9 * second);
    });

    test('takes no more bars than there are', () => {
        const heard = inBars();
        heard.whole = 3;
        expect(stretchAt(heard, second)?.bars).toBe(2);
        expect(wordsOf(lastOf(heard, 8)!)).toEqual({ bars: 2 });
    });

    test('takes the last phrase, whole, when no bars go by', () => {
        const heard = inBars();
        heard.take(said({ to: String(20 * second), phrase: `${12 * second}-${14 * second}` }), 0);
        expect(heard.inBars).toBe(false);
        expect(stretchAt(heard, 13 * second)).toEqual({ from: 12 * second, to: 14 * second, bars: 0 });
        expect(wordsOf(stretchAt(heard, 0)!)).toBe('phrase');
        expect(spanOf(heard)).toBe(16 * second);
    });

    test('takes nothing where nothing was heard', () => {
        expect(stretchAt(new Heard(), 0)).toBeNull();
        expect(wave(new Heard(), -100, 0, 10, (frame) => frame, 38)).toBe('');
    });
});

test('a card is heard on the speaker its cables lead to, else on the first there is', () => {
    const patch = docFromLines(['node a audio.out', 'node b audio.out', 'node s audio.sampler', 'node g audio.gain', 'node loose audio.sampler', 'wire s.audio -> g.audio', 'wire g.audio -> b.audio']);
    expect([speakerOf(patch, 's'), speakerOf(patch, 'loose'), speakerOf(patch)]).toEqual(['b', 'a', 'a']);
});

test('a sound that is dragged before it is there is used once it is', async () => {
    const used: string[] = [];
    whenKept('blob:1:a.wav', (constant) => used.push(constant));
    whenKept(carryKept(Promise.resolve({ constant: 'blob:2:b.wav', seconds: 1 })), (constant) => used.push(constant));
    whenKept(carryKept(Promise.resolve(null)), () => used.push('no'), () => used.push('lost'));
    await Promise.resolve();
    expect(used).toEqual(['blob:1:a.wav', 'blob:2:b.wav', 'lost']);
});
