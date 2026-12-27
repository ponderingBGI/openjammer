import { describe, expect, it } from 'vitest';
import {
    buildScaledArrangement,
    buildScaledCoreModel,
    buildScaledLibrary,
    buildSyntheticMeaningTable,
} from '../scaleFixtures';

describe('scaleFixtures', () => {
    it('buildScaledArrangement is deterministic and hits requested scale', () => {
        const a = buildScaledArrangement({ tracks: 25, clipsPerTrack: 10, notesPerClip: 8 });
        const b = buildScaledArrangement({ tracks: 25, clipsPerTrack: 10, notesPerClip: 8 });
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
        expect(a.tracks).toHaveLength(25);
        expect(a.tracks.reduce((sum, t) => sum + t.clips.length, 0)).toBe(250);
        const midiNotes = Object.values(a.sources ?? {})
            .filter((s) => s.kind === 'midi')
            .reduce((sum, s) => sum + s.notes.length, 0);
        // 4 of every 5 clips are MIDI -> 200 clips * 8 notes = 1,600 notes
        expect(midiNotes).toBe(1_600);
    });

    it('buildScaledCoreModel constructs exact node and wire counts deterministically', () => {
        const a = buildScaledCoreModel({ voices: 9, lfos: 0 });
        const b = buildScaledCoreModel({ voices: 9, lfos: 0 });
        expect(a.patch.nodes.size).toBe(100);
        expect(a.layout.nodes.size).toBe(100);
        expect([...a.patch.nodes.keys()]).toEqual([...b.patch.nodes.keys()]);
        expect([...a.patch.wires.entries()]).toEqual([...b.patch.wires.entries()]);
    });

    it('buildScaledLibrary constructs deterministic folders, kept rows, and semantic things', () => {
        const a = buildScaledLibrary({ count: 200, folderCount: 4, keptCount: 10 });
        const b = buildScaledLibrary({ count: 200, folderCount: 4, keptCount: 10 });
        expect(JSON.stringify(a)).toBe(JSON.stringify(b));
        expect(a.folders).toHaveLength(4);
        expect(a.folders.reduce((sum, f) => sum + f.sounds.length, 0)).toBe(200);
        expect(a.kept).toHaveLength(10);
        expect(a.things).toHaveLength(200);
    });

    it('buildSyntheticMeaningTable matches 128-dim Int8 quantized table invariants', () => {
        const table = buildSyntheticMeaningTable({ dims: 128 });
        expect(table.dims).toBe(128);
        expect(table.pieces.size).toBeGreaterThan(50);
        expect(table.rows.length).toBe(table.pieces.size * 128);
        expect(table.scales.length).toBe(table.pieces.size);
    });
});
