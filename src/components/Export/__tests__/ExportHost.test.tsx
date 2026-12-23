/**
 * Export opens its dialog everywhere: in the desktop app on the core the
 * engine renders the song (`ExportDialog.core.test.tsx`), elsewhere it opens as
 * before. Off the core it waits for playback to stop.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toast = vi.hoisted(() => Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
vi.mock('../../../ai/tauri', () => ({ isTauri: () => false, openExternal: vi.fn() }));
vi.mock('../../../keymap/useKeymap', () => ({ useModalKeymap: vi.fn(), useBindingSet: vi.fn() }));

import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { ExportHost } from '../ExportHost';

const arrangement = {
    name: 'Test song',
    ppq: 960,
    tempoBpm: 120,
    timeSignature: [4, 4],
    tracks: [],
    sources: {},
    locations: [],
} as unknown as Arrangement;

afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    vi.clearAllMocks();
});

const askToExport = () => act(() => { window.dispatchEvent(new Event('openjammer:export-song')); });

describe('Export', () => {
    it('opens in the desktop app on the core, where the engine renders the song', async () => {
        window.history.replaceState(null, '', '/?core=1&desktop=1');
        useArrangementStore.setState({ arrangement, isPlaying: false });
        render(<ExportHost />);
        askToExport();
        expect(toast).not.toHaveBeenCalled();
        expect(await screen.findByRole('dialog')).toBeTruthy();
    });

    it('opens its dialog everywhere else', async () => {
        useArrangementStore.setState({ arrangement, isPlaying: false });
        render(<ExportHost />);
        askToExport();
        expect(toast).not.toHaveBeenCalled();
        expect(await screen.findByRole('dialog')).toBeTruthy();
    });
});
