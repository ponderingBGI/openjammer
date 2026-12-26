/**
 * What was played, in its lane: the lane of the track it plays or of an
 * instrument that has none yet, one press to keep it, and undo to have it back.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_KIND_KEY } from '../../../core/nodeKeys';
import { emptySong } from '../../../song/emptySong';
import { songId } from '../../../core/coreSongNotes';
import { attachCoreInk } from '../../../core/coreInk';
import type { CoreSession } from '../../../core/CoreSession';
import { docFromLines } from '../../../core/protocol';
import type { Connection, GraphNode } from '../../../engine/types';
import { keepLatest, useInk } from '../../../song/ink';
import { Take } from '../../../song/soundInk';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { ArrangementSurface } from '../ArrangementSurface';

beforeAll(() => {
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    HTMLElement.prototype.setPointerCapture = vi.fn();
});

const node = (id: string, kind: string, name: string): [string, GraphNode] => [id, { id, type: 'core-kind', category: 'instruments', position: { x: 0, y: 0 }, data: { [CORE_KIND_KEY]: kind, name }, ports: [], parentId: null, childIds: [] } as unknown as GraphNode];
const wire = (from: string, to: string): [string, Connection] => [`${to}.notes`, { id: `${to}.notes`, sourceNodeId: from, sourcePortId: 'notes', targetNodeId: to, targetPortId: 'notes', type: 'control' }];

const said = new Map<string, (...words: string[]) => void>();
/** A session that only says what is played. */
const session = {
    patch: docFromLines(['node keys keys.in', 'node pads keys.in', 'node synth audio.poly', 'node drums audio.poly', 'wire keys.notes -> synth.notes', 'wire pads.notes -> drums.notes']),
    on: (event: string, hear: (...words: string[]) => void) => { said.set(event, hear); return () => said.delete(event); },
} as unknown as CoreSession;
let detach = () => {};

const play = (keys: string, key: number) => act(() => {
    said.get('noted')!(`note ${keys} on ${key} 0.8`);
    said.get('noted')!(`note ${keys} off ${key}`);
});
const clips = () => useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips) ?? [];

beforeEach(() => {
    useArrangementStore.getState().setArrangement(null);
    useArrangementStore.setState({ playheadTick: 0, playOriginTick: 0, transportPending: null, isPlaying: false, isRecording: false, armedTrackIds: [] });
    useHistoryStore.getState().clear();
    useGraphStore.setState({
        nodes: new Map([node('keys', 'keys.in', 'Keyboard'), node('pads', 'keys.in', 'Pads'), node('synth', 'audio.poly', 'Synth'), node('drums', 'audio.poly', 'Drums')]),
        connections: new Map([wire('keys', 'synth'), wire('pads', 'drums')]),
    });
    detach = attachCoreInk(session);
});
afterEach(() => { cleanup(); detach(); });

describe('what is played', () => {
    it('is in the timeline by itself, and is not in the song until it is kept', () => {
        render(<ArrangementSurface active songNodeId="song-1" />);
        expect(screen.queryByTestId('ink')).toBeNull();
        play('keys', 60);
        expect(screen.getByTestId('ink').querySelectorAll('i')).toHaveLength(1);
        play('keys', 64);
        expect(screen.getByTestId('ink').querySelectorAll('i')).toHaveLength(2);
        expect(clips()).toHaveLength(0);
        expect(useHistoryStore.getState().cursor).toBe(0);
    });

    it('is a clip with one press, chosen like one just made', () => {
        render(<ArrangementSurface active songNodeId="song-1" />);
        play('keys', 60);
        fireEvent.click(screen.getByRole('button', { name: 'Keep the note you played' }));
        expect(clips()).toHaveLength(1);
        expect(useArrangementStore.getState().arrangement!.tracks[0]).toMatchObject({ ref: 'synth' });
        expect(screen.queryByTestId('ink')).toBeNull();
    });

    it('is ink again when that is undone, and in the song again when it is redone', async () => {
        useArrangementStore.getState().setArrangement({ name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [{ id: 'track-1', ref: 'synth', name: 'Synth', clips: [] }] });
        useHistoryStore.getState().clear();
        play('keys', 60);
        act(() => { expect(keepLatest()).toBe(true); });
        expect(keepLatest()).toBe(false);
        expect(clips()).toHaveLength(1);
        await act(async () => { useHistoryStore.getState().undo(); });
        expect(clips()).toHaveLength(0);
        expect(useInk.getState().phrases.at(-1)!.kept).toBe(false);
        await act(async () => { useHistoryStore.getState().redo(); });
        expect(useInk.getState().phrases.at(-1)!.kept).toBe(true);
    });

    it('on another instrument gets that a lane of its own, and a track when it is kept', () => {
        render(<ArrangementSurface active songNodeId="song-1" />);
        play('keys', 60);
        fireEvent.click(screen.getByRole('button', { name: /^Keep/ }));
        const lanes = () => [...document.querySelectorAll('.arrangement-track')].map((lane) => lane.getAttribute('aria-label'));
        expect(lanes()).toHaveLength(1);
        play('pads', 36);
        expect(lanes()).toHaveLength(2);
        expect(useArrangementStore.getState().arrangement!.tracks).toHaveLength(1);
        fireEvent.click(screen.getByRole('button', { name: /^Keep/ }));
        expect(useArrangementStore.getState().arrangement!.tracks.map((track) => track.ref)).toEqual(['synth', 'drums']);
        expect(lanes()).toHaveLength(2);
    });

    it('can be wiped away, and the phrase before it looked at', () => {
        vi.spyOn(performance, 'now').mockReturnValueOnce(0).mockReturnValueOnce(100);
        render(<ArrangementSurface active songNodeId="song-1" />);
        play('keys', 60);
        const { press, release } = useInk.getState();
        act(() => { press('keys', 72, 100, 1e7, { tick: 0, rolling: false, ticksPerMs: 1.92 }, 'synth'); release('keys', 72, 1e7 + 100); });
        expect(useInk.getState().phrases).toHaveLength(2);
        fireEvent.click(screen.getByRole('button', { name: 'The phrase before' }));
        expect(screen.queryByRole('button', { name: 'The phrase before' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'The phrase after' }));
        fireEvent.click(screen.getByRole('button', { name: 'Wipe it away' }));
        expect(screen.queryByTestId('ink')).toBeNull();
        expect(clips()).toHaveLength(0);
    });

    it('is not kept twice while an armed track records it, and another keyboard still is', () => {
        const [id, played] = wire('keys', 'synth');
        useGraphStore.setState((state) => ({ connections: new Map(state.connections).set(id, { ...played, track: songId('track-1') }) }));
        useArrangementStore.getState().setArrangement(emptySong('Synth', 'synth'));
        useArrangementStore.setState({ isRecording: true, armedTrackIds: ['track-1'] });
        play('keys', 60);
        expect(useInk.getState().phrases).toHaveLength(0);
        play('pads', 36);
        expect(useInk.getState().phrases.map((phrase) => phrase.node)).toEqual(['pads']);
    });

    it('stays deleted when it was deleted by hand, whatever is undone after that', () => {
        play('keys', 60);
        keepLatest();
        const { arrangement, apply } = useArrangementStore.getState();
        const source = arrangement!.sources![clips()[0]!.sourceId]!;
        apply({ kind: 'removeNote', noteId: source.kind === 'midi' ? source.notes[0]!.id! : '' });
        apply({ kind: 'setTrackMute', trackId: 'track-1', mute: true });
        useHistoryStore.getState().undo();
        expect(useInk.getState().phrases[0]!.kept).toBe(true);
        // The deletion, and then the keeping.
        useHistoryStore.getState().undo();
        expect(useInk.getState().phrases[0]!.kept).toBe(true);
        useHistoryStore.getState().undo();
        expect(useInk.getState().phrases[0]!.kept).toBe(false);
        useHistoryStore.getState().redo();
        expect(useInk.getState().phrases[0]!.kept).toBe(true);
    });

    it('lets go of the keys when the engine is gone', () => {
        act(() => said.get('noted')!('note keys on 60 0.8'));
        expect(useInk.getState().phrases[0]!.notes[0]!.down).toBe('key');
        act(() => said.get('status')!('retrying'));
        expect(useInk.getState().phrases[0]!.notes[0]!.down).toBeUndefined();
    });

    it('is a clip drawn by hand, unless Escape comes first', () => {
        render(<ArrangementSurface active songNodeId="song-1" />);
        const paper = screen.getByTestId('empty-timeline');
        fireEvent.pointerDown(paper, { button: 0, pointerId: 1, clientX: 10 });
        fireEvent.keyDown(window, { key: 'Escape' });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 10 });
        expect(clips()).toHaveLength(0);
        fireEvent.pointerDown(paper, { button: 0, pointerId: 1, clientX: 10 });
        fireEvent.pointerUp(window, { pointerId: 1, clientX: 10 });
        expect(clips()).toHaveLength(1);
    });
});

it('leaves the selection where the hand put it', () => {
    useEditingContextStore.getState().clearSelection('arrangement');
    play('keys', 60);
    expect(useEditingContextStore.getState().viewports.arrangement.selection.clipIds).toEqual([]);
});

describe('what is sung', () => {
    const sung = (tick: number, seconds: number) => {
        const take = new Take(48_000, 1, 0, 0);
        take.add(new Float32Array(seconds * 48_000).fill(0.2));
        act(() => { useInk.getState().sound('mic', take, performance.now(), { tick, rolling: true, ticksPerMs: 1.92 }); });
        return take;
    };
    const top = (element: Element) => (element as HTMLElement).style.top;

    it('stands under the voice that is there already, which makes room for it', () => {
        useGraphStore.setState({ nodes: new Map([node('mic', 'audio.in', 'Mic')]), connections: new Map() });
        useArrangementStore.getState().setArrangement({
            name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
            sources: { first: { id: 'first', kind: 'audio', name: 'Mic', assetId: 'a', sampleRate: 48_000, channels: 1, frames: 192_000 } },
            tracks: [{ id: 'voice', ref: 'mic', name: 'Mic', clips: [{ id: 'first-clip', sourceId: 'first', startTick: 3840, lengthTick: 7680 }] }],
        } as never);
        const { container } = render(<ArrangementSurface active songNodeId="song-1" />);
        const clip = () => container.querySelector<HTMLElement>('[data-clip-id="first-clip"]')!;
        const alone = clip().style.height;
        expect(top(clip())).toBe('4px');
        sung(3840, 3);
        expect(top(clip())).toBe('4px');
        expect(parseInt(clip().style.height)).toBeLessThan(parseInt(alone) / 2);
        const ink = screen.getByTestId('ink');
        expect(parseInt(top(ink))).toBeGreaterThan(parseInt(clip().style.height));
        expect(ink.style.height).toBe(clip().style.height);
        // Wiped away, the first has its lane back.
        fireEvent.click(screen.getByRole('button', { name: 'Wipe it away' }));
        expect(clip().style.height).toBe(alone);
        // One that is sung where nothing is has the lane to itself.
        sung(15_360, 2);
        expect([top(screen.getByTestId('ink')), screen.getByTestId('ink').style.height, clip().style.height]).toEqual(['4px', alone, alone]);
    });
});
