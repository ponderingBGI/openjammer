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

import { _resetCoreModeForTests } from '../../../core/coreSwitch';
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
    _resetCoreModeForTests(undefined);
    window.history.replaceState(null, '', '/');
    vi.clearAllMocks();
});

const askToExport = () => act(() => { window.dispatchEvent(new Event('openjammer:export-song')); });

describe('Export', () => {
    it('opens in the desktop app on the core, where the engine renders the song', async () => {
        _resetCoreModeForTests(true);
        window.history.replaceState(null, '', '/?core=1&desktop=1');
        useArrangementStore.setState({ arrangement, isPlaying: false });
        render(<ExportHost />);
        askToExport();
        expect(toast).not.toHaveBeenCalled();
        expect(await screen.findByRole('dialog')).toBeTruthy();
    });

    it('off the core, asks to stop playback first', () => {
        useArrangementStore.setState({ arrangement, isPlaying: true });
        render(<ExportHost />);
        askToExport();
        expect(toast).toHaveBeenCalledWith('Stop playback before opening export.');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens its dialog everywhere else', async () => {
        useArrangementStore.setState({ arrangement, isPlaying: false });
        render(<ExportHost />);
        askToExport();
        expect(toast).not.toHaveBeenCalled();
        expect(await screen.findByRole('dialog')).toBeTruthy();
    });
});
