/**
 * Export writes the song at once and says where it went; the dialog is for
 * another format, from there or from the ask field.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn(), loading: vi.fn(), dismiss: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('../../../ai/tauri', () => ({ isTauri: () => false, openExternal: vi.fn() }));
vi.mock('../../../keymap/useKeymap', () => ({ useModalKeymap: vi.fn(), useBindingSet: vi.fn() }));

const renders = vi.hoisted(() => [] as Array<{ ask: { rate: number; bits: string; format: string; tail: unknown }; name: string; follow: { onProgress?: (fraction: number, seconds: number) => void }; end: (outcome: unknown) => void; cancel: () => void }>);
const downloads = vi.hoisted(() => [] as string[]);
vi.mock('../../../core/web/webRender', async (original) => ({
    ...await original<object>(),
    downloadFile: (_file: Blob, name: string) => void downloads.push(name),
    renderInPage: (ask: never, name: string, follow: never) => {
        let end: (outcome: unknown) => void = () => undefined;
        const done = new Promise((resolve) => { end = resolve; });
        renders.push({ ask, name, follow, end, cancel: () => end({ status: 'cancelled', notes: [] }) });
        return { done, cancel: () => end({ status: 'cancelled', notes: [] }) };
    },
}));

import type { Arrangement } from '../../../song/types';
import { useInk } from '../../../song/ink';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useGraphStore } from '../../../store/graphStore';
import { useUiViewStore } from '../../../store/uiViewStore';
import type { GraphNode } from '../../../engine/types';
import { ExportHost } from '../ExportHost';

const arrangement = {
    name: 'Test song',
    ppq: 960,
    tempoBpm: 120,
    timeSignature: [4, 4],
    tracks: [{ id: 'keys', ref: 'keys', name: 'Keys', clips: [{ id: 'one', sourceId: 'one' }] }],
    sources: {},
    locations: [],
} as unknown as Arrangement;

afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.clearAllMocks();
    renders.length = 0;
    downloads.length = 0;
});

const ask = async (event = 'openjammer:export-song') => {
    window.history.replaceState(null, '', '/?core=web');
    useArrangementStore.setState({ arrangement, isPlaying: true });
    render(<ExportHost />);
    act(() => { window.dispatchEvent(new Event(event)); });
    await settle();
};
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const line = (kind: 'loading' | 'success') => toast[kind].mock.lastCall as [string, { description?: string; action: { onClick: () => void } }];

describe('Export', () => {
    it('writes the song at once, asks nothing, and offers another format from where it says so', async () => {
        await ask();
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(renders.map(({ ask: a, name }) => [name, a.format, a.bits, a.rate, a.tail])).toEqual([['Test song.wav', 'wav', '24', 48_000, 'auto']]);
        renders[0]!.follow.onProgress?.(0.4, 1);
        expect(line('loading')[1].description).toBe('40%');
        // Pressed again meanwhile: still the one export.
        act(() => { window.dispatchEvent(new Event('openjammer:export-song')); });
        await settle();
        expect(renders).toHaveLength(1);

        renders[0]!.end({ status: 'rendered', rendered: { clipped: 0 }, file: new Blob(['RIFF']), notes: [] });
        await settle();
        expect(downloads).toEqual(['Test song.wav']);
        expect(line('success')[0]).toBe('Test song.wav');
        act(() => line('success')[1].action.onClick());
        expect(await screen.findByRole('dialog', { name: 'Export song as' })).toBeTruthy();
    });

    it('says when it is too loud, and why it could not', async () => {
        await ask();
        renders[0]!.end({ status: 'rendered', rendered: { clipped: 12 }, file: new Blob(['RIFF']), notes: [] });
        await settle();
        expect(line('success')[1].description).toMatch(/too loud/i);
        act(() => { window.dispatchEvent(new Event('openjammer:export-song')); });
        await settle();
        renders[1]!.end({ status: 'failed', why: 'the song is empty', notes: [] });
        await settle();
        expect(toast.error).toHaveBeenCalledWith('Not exported', expect.objectContaining({ description: 'the song is empty' }));
        expect(downloads).toHaveLength(1);
    });

    it('stops when asked, and leaves no line behind', async () => {
        await ask();
        line('loading')[1].action.onClick();
        await settle();
        expect(toast.dismiss).toHaveBeenCalled();
        expect(downloads).toEqual([]);
    });

    it('opens the dialog for another format', async () => {
        await ask('openjammer:export-as');
        expect(renders).toEqual([]);
        expect(await screen.findByRole('dialog', { name: 'Export song as' })).toBeTruthy();
    });

    it('writes what was just played, which is seen on the timeline and is no clip yet', async () => {
        useArrangementStore.setState({ arrangement: null });
        useUiViewStore.setState({ dockOpen: true, surface: 'canvas' });
        const { press, release, clear } = useInk.getState();
        press('keys', 60, 100, performance.now(), { tick: 0, rolling: false, ticksPerMs: 1.92 }, 'keys');
        release('keys', 60, performance.now() + 200);
        useGraphStore.setState({ nodes: new Map([['keys', { id: 'keys', type: 'core-kind', data: {}, ports: [], position: { x: 0, y: 0 } } as unknown as GraphNode]]) });
        window.history.replaceState(null, '', '/?core=web');
        render(<ExportHost />);
        act(() => { window.dispatchEvent(new Event('openjammer:export-song')); });
        await settle();
        expect(useArrangementStore.getState().arrangement!.tracks.map(({ clips }) => clips.length)).toEqual([1]);
        expect(renders).toHaveLength(1);
        renders[0]!.end({ status: 'cancelled' });
        await settle();
        clear();
        useGraphStore.setState({ nodes: new Map() });
    });

    it('says so when there is no song', () => {
        useArrangementStore.setState({ arrangement: null });
        render(<ExportHost />);
        act(() => { window.dispatchEvent(new Event('openjammer:export-song')); });
        expect(toast).toHaveBeenCalledOnce();
        // Nor while nothing is on the timeline, and in the same place.
        act(() => useArrangementStore.setState({ arrangement: { ...arrangement, tracks: [{ ...arrangement.tracks[0]!, clips: [] }] } }));
        act(() => { window.dispatchEvent(new Event('openjammer:export-song')); });
        expect(toast.mock.calls.map(([, more]) => more.id)).toEqual(['export', 'export']);
        expect(renders).toEqual([]);
    });
});
