/**
 * The timeline tools: one step of the person's undo an edit, ids given to
 * what it adds, a first song started for it, and a plain no to what the song
 * cannot hold.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CoreGraphBinding } from '../../../core/coreGraph';
import { songFromArrangement } from '../../../core/coreSong';
import { docFromLines } from '../../../core/protocol';
import { buildPaperSketch } from '../../../song/songs/paperSketch';
import type { Verb } from '../../../song/verbs';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useHistoryStore } from '../../../store/historyStore';
import { editSong, readSong } from '../song';

const binding = { session: { patch: docFromLines(['node out audio.out']) } } as unknown as CoreGraphBinding;
const undo = () => useArrangementStore.getState().undo();

describe('the first song, and what no song holds', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(null);
        useHistoryStore.getState().clear();
        useHistoryStore.getState().record([{ domain: 'core', verb: { lines: ['set out.gain 0.5'] } }], [{ domain: 'core', verb: { lines: ['unset out.gain'] } }], 'Set value', 'graph');
    });
    afterEach(() => useArrangementStore.getState().setArrangement(null));

    it('starts the first song without clearing the person\'s history, as one step with the edit', () => {
        const result = editSong(binding, { verbs: [{ kind: 'addTrack', index: 0, track: { name: 'Bass', clips: [] } }] } as never);
        expect(result.ok).toBe(true);
        expect(useArrangementStore.getState().arrangement?.tracks.map((t) => t.name)).toEqual(['Bass']);
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['Set value', 'Edit the song']);
        useHistoryStore.getState().undo();
        expect(useArrangementStore.getState().arrangement).toBeNull();
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('takes the new song away again when the edit fails, and keeps the history', () => {
        const result = editSong(binding, { verbs: [{ kind: 'removeTrack', trackId: 'nope' }] } as never);
        expect(result.ok).toBe(false);
        expect(useArrangementStore.getState().arrangement).toBeNull();
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['Set value']);
        expect(useHistoryStore.getState().open).toBeNull();
    });

    it('says a step of the wrong shape is one, in words', () => {
        const result = editSong(binding, { verbs: [{ kind: 'addSource', source: { kind: 'midi', name: 'Bass' } }] } as never);
        expect(result.ok).toBe(false);
        expect(result.summary).toContain('a step lacks something it needs');
        expect(useArrangementStore.getState().arrangement).toBeNull();
    });

    it('refuses a fade of the wrong shape and says the right one', () => {
        const step = (fade: object) => editSong(binding, { verbs: [
            { kind: 'addSource', source: { id: 's', kind: 'midi', name: 'Bass', notes: [], lengthTick: 3840 } },
            { kind: 'addTrack', index: 0, track: { id: 't1', name: 'Bass', clips: [{ id: 'c', sourceId: 's', startTick: 0, lengthTick: 3840 }] } },
            { kind: 'setClipFade', clipId: 'c', edge: 'out', fade },
        ] } as never);
        expect(step({ durationTick: 960 })).toMatchObject({ ok: false, summary: expect.stringContaining('{lengthTick}') });
        expect(step({ lengthTick: 960 }).ok).toBe(true);
        expect(readSong().summary).toContain('loop off');
    });

    it('takes an automation lane and its points, and writes them into the song as an automation node', () => {
        
        const lane = { id: 'l1', ref: 't1:output:gain', param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 0, value: -12 }, { tick: 960, value: 0 }] };
        const result = editSong(binding, { verbs: [
            { kind: 'addTrack', index: 0, track: { id: 't1', name: 'Bass', clips: [] } },
            { kind: 'addAutomationLane', trackId: 't1', index: 0, lane },
        ] } as never);
        expect(result.ok).toBe(true);
        expect(useArrangementStore.getState().arrangement?.tracks[0]?.automation?.map((l) => l.points.length)).toEqual([2]);
        const song = () => [...songFromArrangement(useArrangementStore.getState().arrangement!).nodes.values()].filter((n) => n.kind === 'automation');
        expect(song().map((n) => [n.sets.get('target'), n.sets.get('interp'), n.sets.get('points')])).toEqual([['"gain"', '"Linear"', '"0:-12 960:0"']]);
        const points = editSong(binding, { ops: [{ op: 'setAutomationPoints', laneId: 'l1', points: [{ tick: 480, value: -6 }] }] } as never);
        expect(points.ok).toBe(true);
        expect(song().map((n) => n.sets.get('points'))).toEqual(['"0:-12 480:-6 960:0"']);
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['Set value', 'Edit the song', 'Edit the song']);
    });
});

describe('an edit of the open song', () => {
    beforeEach(() => useArrangementStore.getState().setArrangement(buildPaperSketch()));

    it('describe returns the real song summary', () => {
        expect(readSong().summary).toContain('Paper Sketch No. 1');
    });

    it('applies verbs, MINTS ids for adds, and undoes the whole call with one step', () => {
        const trackId = useArrangementStore.getState().arrangement!.tracks[0]!.id!;
        const sourceId = useArrangementStore.getState().arrangement!.tracks[0]!.clips[0]!.sourceId;
        const res = editSong(binding, { verbs: [
            { kind: 'setTempo', tempoBpm: 96 },
            // an addClip with NO id — the adapter mints it so the inverse can name it.
            { kind: 'addClip', trackId, clip: { sourceId, startTick: 20_000, lengthTick: 240 } },
        ] as Verb[] });
        expect(res.ok).toBe(true);

        const arr = useArrangementStore.getState().arrangement!;
        expect(arr.tempoBpm).toBe(96);
        const added = arr.tracks[0]!.clips[1]!;
        expect(added.id).toBeTruthy(); // minted

        // One undo reverts the WHOLE edit_timeline call (tempo + clip).
        undo();
        const after = useArrangementStore.getState().arrangement!;
        expect(after.tempoBpm).toBe(84);
        expect(after.tracks[0]!.clips).toHaveLength(1); // the added clip is gone
    });

    it('honestly reports a timeline edit queued behind a live gesture', () => {
        const store = useArrangementStore.getState();
        const trackId = store.arrangement!.tracks[0]!.id!;
        store.beginGesture('Performer drag');
        store.previewGesture({ kind: 'setTrackPan', trackId, pan: 0.4 });

        const result = editSong(binding, { verbs: [{ kind: 'setTrackMute', trackId, mute: true }] as Verb[] });

        expect(result).toMatchObject({ ok: true });
        expect(result.summary).toMatch(/will land when the person lets go/);
        expect(store.arrangement!.tracks[0]!.mute).toBeUndefined();
        store.commitGesture();
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.mute).toBe(true);
        expect(readSong().data).toMatchObject({
            lastQueuedEditResult: expect.objectContaining({ status: 'applied' }),
        });
    });

    it('surfaces a queued rejection in transport and the next arrangement description', () => {
        const store = useArrangementStore.getState();
        const clipId = store.arrangement!.tracks[0]!.clips[0]!.id!;
        store.beginGesture('Delete clip');
        store.previewGesture({ kind: 'removeClip', clipId });
        const result = editSong(binding, { verbs: [{ kind: 'setClipMute', clipId, mute: true }] as Verb[] });
        expect(result.summary).toMatch(/^Queued/);
        store.commitGesture();
        expect(useArrangementStore.getState().transportError).toMatch(/rejected/i);
        expect(readSong().data).toMatchObject({
            lastQueuedEditResult: expect.objectContaining({ status: 'rejected' }),
        });
    });

    it('shared moveClips op matches the hand op and is one undo step', () => {
        const clip = useArrangementStore.getState().arrangement!.tracks[0]!.clips[0]!;
        const before = structuredClone(useArrangementStore.getState().arrangement!);
        const result = editSong(binding, { ops: [{ op: 'moveClips', clipIds: [clip.id!], deltaTick: 240 }] });
        expect(result.ok).toBe(true);
        expect(useArrangementStore.getState().arrangement!.tracks[0]!.clips[0]!.startTick).toBe(240);
        undo();
        expect(useArrangementStore.getState().arrangement).toEqual(before);
    });

    it('dispatches createClip as one undoable empty-MIDI document edit', () => {
        const before = structuredClone(useArrangementStore.getState().arrangement!);
        const trackId = before.tracks[0]!.id!;
        const result = editSong(binding, { ops: [{ op: 'createClip', trackId, startTick: 9_600, lengthTick: 3_840, name: 'Drawn' }] });
        expect(result.ok).toBe(true);
        const next = useArrangementStore.getState().arrangement!;
        const clip = next.tracks[0]!.clips.find((item) => item.startTick === 9_600)!;
        expect(next.sources?.[clip.sourceId]).toMatchObject({ kind: 'midi', notes: [], lengthTick: 3_840 });
        undo();
        const undone = useArrangementStore.getState().arrangement!;
        expect({ ...undone, idCounter: before.idCounter }).toEqual(before);
    });

    it('dispatches addMarker through the same reversible marker path as Ctrl+M', () => {
        const before = structuredClone(useArrangementStore.getState().arrangement!);
        const result = editSong(binding, { ops: [{ op: 'addMarker', atTick: 7_680, name: 'Drop' }] });
        expect(result.ok).toBe(true);
        expect(useArrangementStore.getState().arrangement!.locations).toContainEqual(expect.objectContaining({ name: 'Drop', kind: 'mark', startTick: 7_680 }));
        undo();
        const undone = useArrangementStore.getState().arrangement!;
        expect({ ...undone, idCounter: before.idCounter }).toEqual(before);
    });

    it('BC-30..37 dispatches the public piano-note ops through the shared lowering layer', () => {
        const before = structuredClone(useArrangementStore.getState().arrangement!);
        const clip = before.tracks[0]!.clips[0]!;
        const source = before.sources![clip.sourceId]!;
        if (source.kind !== 'midi') throw new Error('fixture clip must be MIDI');
        const target = source.notes[0]!;

        const result = editSong(binding, { ops: [
            { op: 'drawNote', clipId: clip.id!, note: { tick: 123, durTick: 61, pitch: 73, vel: 55 } },
            { op: 'setVelocity', noteIds: [target.id!], mode: 'set', amount: 77 },
            { op: 'transposeNotes', noteIds: [target.id!], semitones: 1 },
            { op: 'quantizeNotes', targets: [target.id!], grid: 240, strength: 100 },
        ] });

        expect(result.ok).toBe(true);
        const nextSource = useArrangementStore.getState().arrangement!.sources![clip.sourceId]!;
        if (nextSource.kind !== 'midi') throw new Error('edited source must remain MIDI');
        expect(nextSource.notes).toContainEqual(expect.objectContaining({ tick: 123, durTick: 61, pitch: 73, vel: 55 }));
        expect(nextSource.notes.find((note) => note.id === target.id)).toEqual(expect.objectContaining({ vel: 77, pitch: target.pitch + 1 }));
        undo();
        const undone = useArrangementStore.getState().arrangement!;
        // Id minting is deliberately monotonic across undo; the song content is exact.
        expect({ ...undone, idCounter: before.idCounter }).toEqual(before);
    });

    it('a bad verb fails the call atomically (no partial apply)', () => {
        const before = useArrangementStore.getState().arrangement!.tempoBpm;
        const res = editSong(binding, { verbs: [
            { kind: 'setTempo', tempoBpm: 70 },
            { kind: 'removeClip', clipId: 'ghost' }, // references a missing id -> throws
        ] as Verb[] });
        expect(res.ok).toBe(false);
        // Nothing committed: the first verb did not land either (applyVerbs is atomic).
        expect(useArrangementStore.getState().arrangement!.tempoBpm).toBe(before);
    });
});

describe('an edit with nothing in it to do', () => {
    it('is refused', () => {
        useArrangementStore.getState().setArrangement(buildPaperSketch());
        expect(editSong(binding, {}).ok).toBe(false);
    });
});

describe('verbs and ops in one edit', () => {
    beforeEach(() => useArrangementStore.getState().setArrangement(buildPaperSketch()));
    const verbs: Verb[] = [{ kind: 'setTempo', tempoBpm: 70 }];

    it('are one step, the verbs first', () => {
        const steps = useHistoryStore.getState().entries.length;
        expect(editSong(binding, { verbs, ops: [{ op: 'addMarker', atTick: 7_680, name: 'Drop' }] })).toEqual({ ok: true, summary: 'Applied 2 timeline edit(s).' });
        const { tempoBpm, locations } = useArrangementStore.getState().arrangement!;
        expect(tempoBpm).toBe(70);
        expect(locations).toContainEqual(expect.objectContaining({ name: 'Drop' }));
        expect(useHistoryStore.getState().entries).toHaveLength(steps + 1);
        undo();
        expect(useArrangementStore.getState().arrangement!.tempoBpm).toBe(84);
    });

    it('are both left out when one of them is wrong', () => {
        expect(editSong(binding, { verbs, ops: [{ op: 'createClip', trackId: 'nobody', startTick: 0, lengthTick: 960 }] }).ok).toBe(false);
        expect(useArrangementStore.getState().arrangement!.tempoBpm).toBe(84);
    });
});
