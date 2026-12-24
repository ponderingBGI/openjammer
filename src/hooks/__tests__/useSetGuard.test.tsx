import { act, cleanup, renderHook } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseAudioLine } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import type { DesktopBridge } from '../../core/desktopBridge';
import { CORE_AUDIO } from '../../core/__tests__/diagnosticEngine';
import { useSetGuard } from '../useSetGuard';

const audio = (sounding: 'yes' | 'no') => parseAudioLine(CORE_AUDIO.replace(/sounding=\S+/, `sounding=${sounding}`))!;

afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    useCoreLive.setState({ audio: null });
});

describe('a set that goes on', () => {
    it('tells the app while something plays, not on every reading, and says when a close was held back', () => {
        const invoke = vi.fn(() => Promise.resolve());
        let held: (() => void) | undefined;
        const bridge = { invoke, listen: (_: string, handler: () => void) => ((held = handler), Promise.resolve(() => undefined)) } as unknown as DesktopBridge;
        const warned = vi.spyOn(toast, 'warning').mockReturnValue('');
        renderHook(() => useSetGuard(bridge));
        act(() => useCoreLive.setState({ audio: audio('no') }));
        expect(invoke).not.toHaveBeenCalled();
        act(() => useCoreLive.setState({ audio: audio('yes') }));
        act(() => useCoreLive.setState({ audio: audio('yes') }));
        expect(invoke.mock.calls).toEqual([['core_playing', { playing: true }]]);
        held?.();
        expect(warned.mock.calls[0]?.[0]).toBe('Still playing');
    });

    it('tells the app once when it is quiet, and not when the engine is only gone', () => {
        const invoke = vi.fn(() => Promise.resolve());
        const bridge = { invoke, listen: () => Promise.resolve(() => undefined) } as unknown as DesktopBridge;
        renderHook(() => useSetGuard(bridge));
        act(() => useCoreLive.setState({ audio: audio('yes') }));
        act(() => useCoreLive.setState({ audio: null }));
        expect(invoke).toHaveBeenCalledTimes(1);
        act(() => useCoreLive.setState({ audio: audio('no') }));
        act(() => useCoreLive.setState({ audio: audio('no') }));
        // Playing again is said at once.
        act(() => useCoreLive.setState({ audio: audio('yes') }));
        expect(invoke.mock.calls).toEqual([true, false, true].map((playing) => ['core_playing', { playing }]));
    });
});
