import { describe, expect, it } from 'vitest';
import { buildPaperSketch } from '../songs/paperSketch';
import { arrangementForExport, readArrangement } from '../project';

describe('Paper Sketch No. 1', () => {
    it('is a multi-track, multi-section arrangement', () => {
        const arr = buildPaperSketch();
        expect(arr.tracks.length).toBeGreaterThanOrEqual(3);
        expect((arr.locations ?? []).filter((location) => location.kind === 'section').length).toBeGreaterThanOrEqual(3);
        expect(arr.tempoBpm).toBe(84);
    });

    it('comes back from its saved JSON as it was (FROZEN-1)', () => {
        const saved = arrangementForExport(buildPaperSketch());
        const reread = readArrangement(JSON.parse(JSON.stringify(saved)));
        expect(reread).toBeDefined();
        expect(reread!.schemaVersion).toBe(2);
        expect(arrangementForExport(reread!)).toEqual(saved);
    });

    it('readArrangement refuses a future major version + ignores a non-arrangement blob', () => {
        expect(readArrangement({ ...buildPaperSketch(), schemaVersion: 999 })).toBeUndefined();
        expect(readArrangement({ nope: true })).toBeUndefined();
        expect(readArrangement(null)).toBeUndefined();
    });
});
