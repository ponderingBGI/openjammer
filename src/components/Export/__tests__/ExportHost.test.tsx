/**
 * Export in the desktop app on the core: the old engine's export command is not
 * there, so the dialog is not offered; the person is told instead. Elsewhere it
 * opens as before.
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
    it('is not offered in the desktop app on the core, and says so', () => {
        _resetCoreModeForTests(true);
        window.history.replaceState(null, '', '/?core=1&desktop=1');
        useArrangementStore.setState({ arrangement, isPlaying: false });
        render(<ExportHost />);
        askToExport();
        expect(toast).toHaveBeenCalledWith('Export is not available on the new core yet.');
        expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens its dialog everywhere else', () => {
        useArrangementStore.setState({ arrangement, isPlaying: false });
        render(<ExportHost />);
        askToExport();
        expect(toast).not.toHaveBeenCalled();
        expect(screen.getByRole('dialog')).toBeTruthy();
    });
});
