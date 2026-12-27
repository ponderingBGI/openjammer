import { describe, expect, it } from 'vitest';
import { copyNotes, eraseNotes, moveClips, moveNotes, quantizeNotes, resizeNotes, splitNotes, transposeNotes } from '../ops';
import { withTakes } from '../takes';
import type { Arrangement, ArrangementTrack, MidiSource } from '../types';

function makeSong(): Arrangement {
    const sources: Record<string, MidiSource> = {
        s0: {
            id: 's0',
            kind: 'midi',
            name: 's0',
            lengthTick: 3840,
            notes: [
                { id: 'n0', tick: 120, durTick: 480, pitch: 60, vel: 90 },
                { id: 'n1', tick: 1440, durTick: 480, pitch: 64, vel: 96 },
            ],
            bend: [{ tick: 0, value: 0 }, { tick: 120, value: 0.5 }, { tick: 600, value: 0 }],
        },
        s1: {
            id: 's1',
            kind: 'midi',
            name: 's1',
            lengthTick: 3840,
            notes: [
                { id: 'n2', tick: 240, durTick: 960, pitch: 67, vel: 100 },
                { id: 'n3', tick: 1440, durTick: 480, pitch: 72, vel: 85 },
            ],
        },
    };
    const tracks: ArrangementTrack[] = [
        { id: 't0', ref: 't0', clips: [{ id: 'c0', sourceId: 's0', startTick: 0, lengthTick: 3840 }] },
        { id: 't1', ref: 't1', clips: [{ id: 'c1', sourceId: 's1', startTick: 0, lengthTick: 3840 }] },
    ];
    return { name: 'ops-index', tempoBpm: 120, ppq: 960, graph: { nodes: [], connections: [] }, sources, tracks };
}

describe('indexed song ops equivalence', () => {
    it('resolves valid and missing note IDs across multiple sources with bendsAlong scoping', () => {
        const song = makeSong();
        const moved = moveNotes(song, ['n0', 'missing-a', 'n2', 'missing-b'], 240, 2);
        expect(moved.skipped).toEqual(['missing-a', 'missing-b']);
        expect(moved.verbs.filter((v) => v.kind === 'editNote')).toEqual([
            { kind: 'editNote', noteId: 'n0', patch: { tick: 360, pitch: 62 } },
            { kind: 'editNote', noteId: 'n2', patch: { tick: 480, pitch: 69 } },
        ]);
        // Only s0 has a bend strip; moving n0 carries its bend along.
        expect(moved.verbs.some((v) => v.kind === 'setSourceStrip' && v.sourceId === 's0')).toBe(true);

        // Warm cache reuse on subsequent ops for the same Arrangement.
        const quantized = quantizeNotes(song, ['n0', 'n2', 'missing-a'], { startGrid: 480 });
        expect(quantized.verbs.filter((v) => v.kind === 'editNote').length).toBe(2);

        const resized = resizeNotes(song, ['n0', 'n2'], 'end', { deltaTick: 240 });
        expect(resized.verbs.filter((v) => v.kind === 'editNote').length).toBe(2);

        let seq = 0;
        const mint = (prefix: string) => `${prefix}-${++seq}`;
        const copied = copyNotes(song, ['n0', 'missing-x', 'n2'], 480, 0, mint);
        expect(copied.selectedNoteIds).toEqual(['note-1', 'note-2']);
        expect(copied.skipped).toEqual(['missing-x']);

        const split = splitNotes(song, ['n2', 'missing-y'], 720, mint);
        expect(split.selectedNoteIds).toEqual(['note-3']);
        expect(split.skipped).toEqual(['missing-y']);

        const transposed = transposeNotes(song, ['n1', 'n3'], 5);
        expect(transposed.verbs).toEqual([
            { kind: 'editNote', noteId: 'n1', patch: { pitch: 69 } },
            { kind: 'editNote', noteId: 'n3', patch: { pitch: 77 } },
        ]);

        const erased = eraseNotes(song, { noteIds: ['n0', 'missing-z'] });
        expect(erased.skipped).toEqual(['missing-z']);
        expect(erased.verbs.some((v) => v.kind === 'removeNote' && v.noteId === 'n0')).toBe(true);
        expect(erased.verbs.some((v) => v.kind === 'setSourceStrip' && v.sourceId === 's0')).toBe(true);
    });

    it('handles clip moves and withTakes consistently regardless of input clip order', () => {
        const song = makeSong();
        const moved = moveClips(song, ['c1', 'c0'], 480);
        expect(moved.verbs).toEqual([
            { kind: 'moveClip', clipId: 'c1', startTick: 480, trackId: 't1' },
            { kind: 'moveClip', clipId: 'c0', startTick: 480, trackId: 't0' },
        ]);
        expect(withTakes(song, ['c1', 'c0'])).toEqual(['c1', 'c0']);
    });

    it('stays correct if a caller appends a track to arrangement.tracks in place', () => {
        const song = makeSong();
        expect(moveClips(song, ['c0'], 120).verbs.length).toBe(1);
        song.tracks.push({ id: 't2', ref: 't2', clips: [{ id: 'c2', sourceId: 's1', startTick: 0, lengthTick: 960 }] });
        const moved = moveClips(song, ['c2'], 120);
        expect(moved.verbs).toEqual([{ kind: 'moveClip', clipId: 'c2', startTick: 120, trackId: 't2' }]);
    });
});
