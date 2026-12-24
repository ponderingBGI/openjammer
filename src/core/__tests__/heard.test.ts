import { describe, expect, it as test } from 'vitest';
import { Heard, parseHeard, POINT } from '../heard';
import { lastOf, spanOf, stretchAt, wave, wordsOf } from '../../components/Nodes/drawn/strip';
import { attachTakeNames, itemIdOf } from '../coreLibrary';
import type { CoreSession } from '../CoreSession';
import { useCoreTransport } from '../coreTransport';
import { useLibraryStore } from '../../store/libraryStore';
import { attachKeep, barKept, speakerOf } from '../keepHeard';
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

    test('is something from the first sound on, and stays so when a minute of silence went by', () => {
        const heard = new Heard();
        heard.take(said({ points: `0:${points(0, 0)}` }), 0);
        expect(heard.sounded).toBe(false);
        heard.take(said({ to: '96000', points: `2:${points(1)}` }), 400);
        expect(heard.sounded).toBe(true);
        heard.take(said({ from: '96000', to: '9000000', points: `3:${points(0)}` }), 800);
        expect(heard.sounded).toBe(true);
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

describe('where kept bars began', () => {
    const at = (position: number, state: 'playing' | 'paused' = 'playing') => ({ node: 'clock', state, position, bar: 1, beat: 1, bpm: 120, meter: [4, 4] as [number, number], map: false, loop: false });

    test('is counted back from now to the line they ended at', () => {
        // Two bars up to beat 16; their file came right after it, a beat on, and past the next line.
        expect([barKept(at(16.1), 0.05, 2), barKept(at(17), 0.5, 2), barKept(at(21), 2.5, 2)]).toEqual([2, 2, 2]);
        // Heard a little after its beat, and one that was paused in the bar after.
        expect([barKept(at(16), 0.02, 2), barKept(at(18, 'paused'), 9, 2)]).toEqual([2, 2]);
    });

    test('is said on the shelf, also when the file comes after the next line', async () => {
        const hear: Array<(...said: unknown[]) => void> = [];
        const session = {
            on: (event: string, listener: (...said: unknown[]) => void) => { if (event === 'recorded') hear.push(listener); return () => {}; },
            transport: async () => ({ ok: true, lines: [{ head: 'transport', rest: 'clock playing position=21 bar=6 beat=2 bpm=120 meter=4/4' }] }),
        } as unknown as CoreSession;
        useCoreTransport.setState({ node: 'clock' });
        attachTakeNames(session);
        attachKeep(session);
        const [bars, phrase] = ['a'.repeat(64), 'b'.repeat(64)];
        for (const listener of hear) listener('out', `blob:${bars}:2-bars.wav`, 4, 1, 2.5);
        for (const listener of hear) listener('out', `blob:${phrase}:phrase.wav`, 4, 2, 2.5);
        await new Promise((done) => { setTimeout(done); });
        const { items } = useLibraryStore.getState();
        expect([items[itemIdOf(bars)]!.bar, items[itemIdOf(phrase)]!.bar]).toEqual([2, undefined]);
        useCoreTransport.setState({ node: null });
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
