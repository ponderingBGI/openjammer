import { describe, expect, it, vi } from 'vitest';
import { createWorkerHandler, type Answer } from '../meaning.worker';
import { meaningOf, Meanings, piecesOf, type Table } from '../words';

/** Three directions: dark, bright, and a piece that goes on a word. */
const table: Table = {
    pieces: new Map(['cave', 'dark', 'sun', '##ny', 'über', 'uber', ',', '洞'].map((piece, n) => [piece, n])),
    rows: Int8Array.from([100, 0, 10, 100, 0, 0, 0, 100, 0, 0, 50, 50, 1, 1, 1, 0, 0, 100, 0, 0, 1, 90, 0, 0]),
    scales: new Float32Array(8).fill(0.01),
    dims: 3,
};

describe('what words mean', () => {
    it('takes a word apart into the longest pieces the table has', () => {
        expect(piecesOf(table, 'Sunny cave')).toEqual([2, 3, 0]);
        expect(piecesOf(table, 'Über,洞')).toEqual([5, 6, 7]);
    });
    it('passes over a word it has no pieces for, and says nothing of none', () => {
        expect(piecesOf(table, 'sunxx dark')).toEqual([1]);
        expect(meaningOf(table, 'xyz')).toBeNull();
        expect(meaningOf(table, '')).toBeNull();
    });
    it('finds what is nearest by any way it is said, and leaves out what is far', () => {
        const all = new Meanings(table);
        all.hold([{ id: 'lamp', says: ['sun'] }, { id: 'reverb', says: ['sun', 'cave'] }, { id: 'none', says: ['xyz'] }]);
        expect(all.near('dark').map(({ id }) => id)).toEqual(['reverb']);
        expect(all.near('xyz')).toEqual([]);
    });
    it('matches exact naive reference scores and ordering on 128-dim embeddings with Cauchy-Schwarz pruning', () => {
        const dims = 128;
        const vocab = 128;
        const pieces = new Map<string, number>();
        for (let i = 0; i < vocab; i++) pieces.set(i < 96 ? `w${i}` : `##s${i - 96}`, i);
        const rows = new Int8Array(vocab * dims);
        const scales = new Float32Array(vocab);
        let seed = 0x51a7_2026;
        const rand = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 4294967296;
        };
        for (let i = 0; i < vocab; i++) {
            scales[i] = 0.005 + rand() * 0.02;
            for (let d = 0; d < dims; d++) rows[i * dims + d] = Math.floor(rand() * 255) - 127;
        }
        // Include a sparse high-energy token concentrated entirely in the second half (dims 64..127)
        // to prove Cauchy-Schwarz pruning never drops tail-heavy vectors.
        for (let d = 0; d < dims; d++) rows[95 * dims + d] = d >= 64 ? 120 : 0;
        scales[95] = 0.01;

        const big: Table = { pieces, rows, scales, dims };
        const things = [
            { id: 'tail-only', says: ['w95'] },
            { id: 'shared-a', says: ['w1 w2', 'w3'] },
            { id: 'shared-b', says: ['w1 w2', 'w1 w2'] },
            { id: 'empty', says: [] },
            { id: 'unknown', says: ['nope'] },
            ...Array.from({ length: 200 }, (_, i) => ({
                id: `item-${i}`,
                says: [`w${i % 95} w${(i * 7 + 3) % 95}`, `w${(i * 11) % 95}`],
            })),
        ];

        const fast = new Meanings(big);
        fast.hold(things);

        const naiveNear = (query: string) => {
            const wanted = meaningOf(big, query);
            if (!wanted) return [];
            const scored = things.map(({ id, says }) => {
                let best = 0;
                for (const phrase of says) {
                    const vec = meaningOf(big, phrase);
                    if (!vec) continue;
                    let dot = 0;
                    for (let d = 0; d < dims; d++) dot += vec[d]! * wanted[d]!;
                    if (dot > best) best = dot;
                }
                return { id, near: best };
            }).sort((a, b) => b.near - a.near);
            return scored.filter(({ near }) => near >= 0.5 && near >= scored[0]!.near - 0.25);
        };

        for (const query of ['w95', 'w1 w2', 'w0 w3', 'w12 w45', 'w10##s1', 'unknown']) {
            const got = fast.near(query);
            const expected = naiveNear(query);
            expect(got.map(({ id }) => id)).toEqual(expected.map(({ id }) => id));
            for (let i = 0; i < got.length; i++) {
                expect(got[i]!.near).toBeCloseTo(expected[i]!.near, 5);
            }
        }
    });
    it('handles empty catalogs, repeated hold() calls, and ASCII vs Unicode punctuation identically', () => {
        const all = new Meanings(table);
        expect(all.near('dark')).toEqual([]);
        all.hold([]);
        expect(all.near('dark')).toEqual([]);
        all.hold([{ id: 'first', says: ['cave'] }]);
        expect(all.near('dark').map(({ id }) => id)).toEqual(['first']);
        all.hold([{ id: 'second', says: ['sun'] }]);
        expect(all.near('dark')).toEqual([]);
        expect(all.near('sun').map(({ id }) => id)).toEqual(['second']);
        expect(piecesOf(table, 'cave,dark')).toEqual([0, 6, 1]);
        // Reordered subset after earlier hold() exercises non-sequential cache-slab packing.
        all.hold([{ id: 'rev-a', says: ['sun', 'cave'] }, { id: 'rev-b', says: ['cave'] }]);
        expect(all.near('dark').map(({ id }) => id)).toEqual(['rev-a', 'rev-b']);
        // Mid-phrase non-ASCII combining mark triggers Unicode fallback identically to NFD.
        expect(piecesOf(table, 'cave caf\u00e9 dark')).toEqual([0, 1]);
        expect(piecesOf(table, 'CAVE, DARK!')).toEqual([0, 6, 1]);
    });
});

describe('meaning worker queue', () => {
    it('coalesces superseded hold calls when no ask arrived in between', async () => {
        const meanings = new Meanings(table);
        const holdSpy = vi.spyOn(meanings, 'hold');
        let finishLoad!: (m: Meanings | null) => void;
        const answers: Answer[] = [];
        const handle = createWorkerHandler(
            () => new Promise<Meanings | null>((resolve) => { finishLoad = resolve; }),
            (answer) => answers.push(answer),
        );
        handle({ from: '/meaning/' });
        handle({ hold: [{ id: 'a', says: ['cave'] }] });
        handle({ hold: [{ id: 'b', says: ['sun'] }] });
        handle({ ask: 1, words: 'sun' });
        finishLoad(meanings);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(holdSpy).toHaveBeenCalledTimes(1);
        expect(answers).toHaveLength(1);
        expect(answers[0]!.ask).toBe(1);
        expect(answers[0]!.meant.map(({ id }) => id)).toEqual(['b']);
    });

    it('preserves strict ordering for interleaved hold A, ask 1, hold B, ask 2 while loading', async () => {
        const meanings = new Meanings(table);
        const holdSpy = vi.spyOn(meanings, 'hold');
        let finishLoad!: (m: Meanings | null) => void;
        const answers: Answer[] = [];
        const handle = createWorkerHandler(
            () => new Promise<Meanings | null>((resolve) => { finishLoad = resolve; }),
            (answer) => answers.push(answer),
        );
        handle({ from: '/meaning/' });
        handle({ hold: [{ id: 'only-a', says: ['cave'] }] });
        handle({ ask: 1, words: 'dark' });
        handle({ hold: [{ id: 'only-b', says: ['sun'] }] });
        handle({ ask: 2, words: 'dark' });
        handle({ ask: 3, words: 'sun' });
        finishLoad(meanings);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(holdSpy).toHaveBeenCalledTimes(2);
        expect(answers.map(({ ask, meant }) => [ask, meant.map(({ id }) => id)])).toEqual([
            [1, ['only-a']],
            [2, []],
            [3, ['only-b']],
        ]);
    });
});
