import { describe, expect, it } from 'vitest';
import type { FoundSong } from '../coreSongs';
import type { CoreNode } from '../protocol';
import { hitInputs, linesCutAtHits } from '../sampleHits';

const HASH = 'a'.repeat(64);
/** Two seconds with a beat every half, its lows loud at each of `hits`. */
function beat(hits: number[]): FoundSong {
    const bands = new Uint8Array(300 * 3);
    for (const hit of hits) bands.fill(200, Math.round(hit * 150) * 3, Math.round(hit * 150) * 3 + 30);
    return { seconds: 2, bpm: 120, first: 0, key: null, loud: -14, peak: 1, bands, hits };
}
const none = new Map<string, string>();

describe('a sample is cut at its hits', () => {
    it('with a piece for each, the strongest first', () => {
        expect(hitInputs(beat([1, 0.005, 1.50004, 0.5]), none)).toEqual({ hits: '"1 0.005 1.5 0.5"', slices: '4' });
        // As many as somebody chose.
        expect(hitInputs(beat([1, 0]), new Map([['slices', '2']]))).toEqual({ hits: '"1 0"' });
        const many = Array.from({ length: 40 }, (_, n) => n / 20);
        expect(hitInputs(beat(many), none)).toMatchObject({ slices: '16' });
    });

    it('from the first hit when there is only silence before it, and not otherwise', () => {
        expect(hitInputs(beat([1, 0.5]), none)).toEqual({ hits: '"1 0.5"', slices: '2', start: '0.25' });
        expect(hitInputs(beat([1, 0.5]), new Map([['start', '0']]))).toEqual({ hits: '"1 0.5"', slices: '3' });
        const hum = beat([1, 0.5]);
        hum.bands.fill(40, 0, 30);
        expect(hitInputs(hum, none)).toEqual({ hits: '"1 0.5"', slices: '3' });
    });

    it('and evenly when it has none, whatever the sample before it had', () => {
        expect(hitInputs(beat([0.5]), none)).toEqual({});
        expect(hitInputs(null, new Map([['hits', '"1 2"']]))).toEqual({ hits: null });
    });

    it('in the same step as an edit that puts it there', () => {
        const sample = `blob:${HASH}:beat.wav`;
        const node: CoreNode = { kind: 'audio.slicer', sets: new Map([['sample', sample]]) };
        const cut = (lines: string[], found: FoundSong | null | undefined) => linesCutAtHits(lines, (_, id) => (id === 'chop' ? node : undefined), () => found);
        const made = `node chop audio.slicer cut=0 sample=${sample}`;
        expect(cut([made, 'wire chop.audio -> out.audio'], beat([1, 0]))).toEqual({ lines: [made, 'set chop.hits "1 0"', 'set chop.slices 2', 'wire chop.audio -> out.audio'], cut: ['chop'], unread: [] });
        expect(cut([`inside my.kit set chop.sample ${sample}`], beat([1, 0])).lines[1]).toBe('inside my.kit set chop.hits "1 0"');
        expect(cut(['kind chop audio.slicer'], beat([1, 0])).lines).toEqual(['kind chop audio.slicer', 'set chop.hits "1 0"', 'set chop.slices 2']);
        expect(cut([made], undefined)).toEqual({ lines: [made], cut: [], unread: [HASH] });
        // Who says how it is cut is asked no more.
        expect(cut([made, 'set chop.even 1'], undefined)).toEqual({ lines: [made, 'set chop.even 1'], cut: [], unread: [] });
        expect(cut([`set lead.sample ${sample}`], undefined).unread).toEqual([]);
    });
});
