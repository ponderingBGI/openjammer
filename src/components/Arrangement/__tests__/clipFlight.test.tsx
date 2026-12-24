/** Into a clip and out again: where one ends up, and that what a hand plays in there stays in there. */

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { CoreSession } from '../../../core/CoreSession';
import { attachCoreInk } from '../../../core/coreInk';
import { songId } from '../../../core/coreSongNotes';
import { CORE_KIND_KEY } from '../../../core/nodeKeys';
import { docFromLines } from '../../../core/protocol';
import type { GraphNode } from '../../../engine/types';
import { keepLatest, useInk } from '../../../song/ink';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useTrackLaneViewStore } from '../../../store/trackLaneViewStore';
import { DOCK_SIZE, INSIDE_SIZE, useUiViewStore } from '../../../store/uiViewStore';
import { chosen, goInside, notes, press, SONG, stubBrowser } from '../../PianoRoll/__tests__/inside';

/** The field beside a header of 148 px in a window of 1000. */
const FIELD = 852;
const view = () => {
    const { leftTick, pxPerTick, yOrigin } = useEditingContextStore.getState().viewports.arrangement;
    return { leftTick, pxPerTick, yOrigin };
};
const enter = (trackId: string, clipId: string) => act(() => useTrackLaneViewStore.getState().enterClip(trackId, clipId));
const leave = () => act(() => useTrackLaneViewStore.getState().leaveClip());
const clips = () => useArrangementStore.getState().arrangement!.tracks[0]!.clips;

beforeAll(stubBrowser);
beforeEach(() => useUiViewStore.setState({ dockSize: DOCK_SIZE, sizeBefore: null }));
afterEach(cleanup);

describe('the way into a clip', () => {
    it('ends with the whole clip in sight, its lane open and the hands on its notes', () => {
        goInside();
        const { leftTick, pxPerTick } = view();
        expect(leftTick).toBeLessThan(3840);
        expect(leftTick + FIELD / pxPerTick).toBeGreaterThan(3840 + 7680);
        expect(useTrackLaneViewStore.getState().openLanes).toMatchObject({ bass: { clipId: 'line-1', at: 1 } });
        expect(document.querySelectorAll('.piano-roll-note[data-note-id]')).toHaveLength(3);
        expect(document.querySelectorAll('.piano-key').length).toBeGreaterThan(8);
        expect(useUiViewStore.getState().dockSize).toBe(INSIDE_SIZE);
    });

    it('leads back to just where one was, through as many clips as one went', () => {
        goInside();
        leave();
        act(() => useEditingContextStore.getState().setViewport('arrangement', { leftTick: 960, pxPerTick: 0.03 }));
        const before = view();
        enter('bass', 'line-1');
        expect(view()).not.toEqual(before);
        enter('drums', 'beat-1');
        expect(useTrackLaneViewStore.getState().openLanes).toEqual({ drums: expect.objectContaining({ clipId: 'beat-1', at: 1 }) });
        leave();
        expect(view().leftTick).toBeCloseTo(before.leftTick);
        expect(view().pxPerTick).toBeCloseTo(before.pxPerTick);
        expect(useTrackLaneViewStore.getState().openLanes).toEqual({});
        expect(useUiViewStore.getState().dockSize).toBe(DOCK_SIZE);
        expect(chosen().clipIds).toEqual(['beat-1']);
    });

    it('is a double click on the clip, and a click beside it leads out', () => {
        goInside();
        leave();
        fireEvent.dblClick(screen.getAllByRole('listitem', { name: /^Bass — bars/ })[0]!);
        expect(useTrackLaneViewStore.getState().inside?.clipId).toBe('line-1');
        act(() => { fireEvent.click(screen.getByRole('button', { name: 'Out of the clip' })); });
        expect(useTrackLaneViewStore.getState().inside).toBeNull();
    });

    it('leaves a sound alone: there are no notes in it', () => {
        const song = structuredClone(SONG);
        song.sources!.line = { id: 'line', kind: 'audio', name: 'Line', assetId: 'ab', frames: 48_000, sampleRate: 48_000, channels: 1 } as never;
        goInside('bass', 'line-1', song);
        expect(useTrackLaneViewStore.getState().inside).toBeNull();
        expect(document.querySelector('.piano-roll')).toBeNull();
    });
});

describe('what is played inside a clip', () => {
    const node = (id: string, kind: string): [string, GraphNode] => [id, { id, type: 'core-kind', category: 'instruments', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind, name: id }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode];
    /** A session that only says what is played. */
    let say: (line: string) => void = () => undefined;
    const session = {
        patch: docFromLines(['node keys keys.in', 'node bass audio.poly', 'wire keys.notes -> bass.notes']),
        on: (event: string, hear: (line: string) => void) => { if (event === 'noted') say = hear; return () => undefined; },
    } as unknown as CoreSession;
    const play = (key: number) => act(() => { say(`note keys on ${key} 0.8`); say(`note keys off ${key}`); });
    let detach = () => {};
    beforeEach(() => {
        useInk.setState(useInk.getInitialState(), true);
        // The keyboard plays the bass through its track.
        const track = songId('bass');
        useGraphStore.setState({
            nodes: new Map([node('keys', 'keys.in'), node('bass', 'audio.poly')]),
            connections: new Map([[`${track}.input`, { id: `${track}.input`, sourceNodeId: 'keys', sourcePortId: 'notes', targetNodeId: 'bass', targetPortId: 'notes', type: 'control', track }]]),
        });
        detach = attachCoreInk(session);
    });
    afterEach(() => detach());

    it('has the playhead in the clip: one goes there with it', () => {
        goInside();
        expect(useArrangementStore.getState().playheadTick).toBe(3840);
        // Already in it, it stays.
        leave();
        act(() => useArrangementStore.setState({ playheadTick: 5000, transportPending: null }));
        enter('bass', 'line-1');
        expect(useArrangementStore.getState().playheadTick).toBe(5000);
    });

    it('becomes part of that clip, and undone it is ink again', async () => {
        goInside();
        act(() => useArrangementStore.setState({ playheadTick: 5760, transportPending: null }));
        play(60);
        expect(clips()).toHaveLength(2);
        act(() => { expect(keepLatest()).toBe(true); });
        expect(clips()).toHaveLength(2);
        const mine = useArrangementStore.getState().arrangement!.sources![clips()[0]!.sourceId]!;
        expect(mine.kind === 'midi' && mine.notes.find((note) => note.pitch === 60)).toMatchObject({ tick: 1920 });
        // The other clip had the same notes, and still has: this one has its own now.
        expect(notes()).toHaveLength(3);
        expect(clips()[1]!.sourceId).toBe('line');
        press('z', { ctrlKey: true });
        await act(async () => undefined);
        expect(clips()[0]!.sourceId).toBe('line');
        expect(useInk.getState().phrases.at(-1)!.kept).toBe(false);
        expect(useHistoryStore.getState().cursor).toBe(0);
    });

    it('is a clip of its own when one is not inside', () => {
        goInside();
        leave();
        act(() => useArrangementStore.setState({ playheadTick: 5760, transportPending: null }));
        play(60);
        act(() => { keepLatest(); });
        expect(clips()).toHaveLength(3);
    });
});
