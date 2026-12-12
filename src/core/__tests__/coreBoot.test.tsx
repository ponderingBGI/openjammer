/**
 * Boot on the core (`?core=1`): the old engine's crash recovery stays out of a
 * patch the engine serves. It restores nothing into it, leaves no session marker
 * (a crash on the core must not push the old engine's sessions towards Safe
 * Mode), and writes no emergency backup of the served patch for the old
 * engine's next boot to "recover".
 */

import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toastSuccess = vi.fn();
vi.mock('sonner', () => ({ toast: { success: toastSuccess, error: vi.fn(), warning: vi.fn(), dismiss: vi.fn() } }));
vi.mock('../../audio/executor', () => ({
    getExecutor: () => ({ subscribeSignalLevels: () => () => {}, subscribeTransport: () => () => {}, getTimelineBackend: () => 'wasm' }),
    isTauri: () => false,
}));

const { _resetCoreModeForTests } = await import('../coreSwitch');
const { useCrashRecovery } = await import('../../persistence/recovery/useCrashRecovery');
const { EMERGENCY_KEY, writeEmergencyBackup } = await import('../../persistence/recovery/webPayloads');
const { registerEmergencyFlush } = await import('../../persistence/recovery/emergencyFlush');
const { useGraphStore } = await import('../../store/graphStore');

const MARKER = 'openjammer-recovery-marker';

beforeEach(() => {
    localStorage.clear();
    toastSuccess.mockReset();
});

afterEach(() => {
    cleanup();
    _resetCoreModeForTests(undefined);
});

describe('crash recovery on the core', () => {
    it('leaves no marker and flushes no backup, on boot or on leaving', () => {
        _resetCoreModeForTests(true);
        const flush = vi.fn(() => writeEmergencyBackup({ nodes: [], connections: [], arrangement: null } as never));
        const unregister = registerEmergencyFlush(flush);
        const loadGraph = vi.spyOn(useGraphStore.getState(), 'loadGraph');
        const { result } = renderHook(() => useCrashRecovery());
        window.dispatchEvent(new Event('pagehide'));
        expect(localStorage.getItem(MARKER)).toBeNull();
        expect(flush).not.toHaveBeenCalled();
        expect(localStorage.getItem(EMERGENCY_KEY)).toBeNull();
        expect(loadGraph).not.toHaveBeenCalled();
        expect(result.current.safeMode).toBeNull();
        unregister();
    });

    it('still runs on the old engine', () => {
        _resetCoreModeForTests(false);
        renderHook(() => useCrashRecovery());
        expect(localStorage.getItem(MARKER)).not.toBeNull();
    });
});
