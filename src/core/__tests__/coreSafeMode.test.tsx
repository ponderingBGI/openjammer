import { getHintState } from '@openjammer/oj-ui';
/**
 * Safe Mode on the core (F4): when the desktop app gave up on an engine that
 * kept crashing on its patch, the banner offers to start it with its plugins
 * and worker programs held back; while it runs so, the banner says it and
 * offers to start normally. A plugin node held back says so on its face.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { CoreStatusHost } from '../../components/CoreStatus/CoreStatusHost';
import { useCoreRuntime } from '../coreRuntime';
import { desktopEngineView } from '../coreStatusView';
import { parsePluginLine } from '../coreLive';
import { restartDesktopEngine, type DesktopEngineStatus } from '../desktopEngine';

/** What a control says on hover, through the one hint system: its hint, then its explain words. */
function hoverHint(element: Element): string {
    fireEvent.pointerEnter(element, { pointerType: 'mouse' });
    const target = getHintState().target;
    return [target?.hint, target?.explain].filter(Boolean).join(' ');
}

afterEach(() => {
    cleanup();
    useCoreRuntime.setState({ binding: null, status: 'idle', detail: undefined, engine: undefined });
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    vi.clearAllMocks();
});

const PATCH = '/home/me/Documents/OpenJammer/Song/Song.oj';
const gaveUp = (safe = false, attempts = 5): DesktopEngineStatus => ({ state: 'gave-up', patch: PATCH, attempts, reason: 'the engine stopped (signal 11)', safe });
const runningSafe: DesktopEngineStatus = { state: 'running', patch: PATCH, door: { url: 'ws://127.0.0.1:1', word: 'w' }, pid: 9, restarts: 0, safe: true };

function tauri() {
    const invoke = vi.fn(async () => undefined);
    (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: vi.fn() } };
    return invoke;
}

describe('Safe Mode in the desktop app', () => {
    it('is offered only after the engine crashed again and again, and not again in Safe Mode', () => {
        expect(desktopEngineView(gaveUp())).toMatchObject({ offerSafeMode: true, offerRestart: true });
        // No engine found, no patch: nothing to hold back.
        expect(desktopEngineView(gaveUp(false, 0))?.offerSafeMode).toBe(false);
        // Safe Mode gave up too: say so, and offer a plain start only.
        const safeFailed = desktopEngineView(gaveUp(true));
        expect(safeFailed).toMatchObject({ offerSafeMode: false, offerRestart: true });
        expect(safeFailed?.message).toContain('started again 5 times in Safe Mode');
        // A normal engine that serves says nothing.
        expect(desktopEngineView({ ...runningSafe, safe: false })).toBeNull();
    });

    it('starts the engine in Safe Mode on the person’s click, and normally from Safe Mode', () => {
        const invoke = tauri();
        useCoreRuntime.setState({ status: 'retrying', engine: gaveUp() });
        const { unmount } = render(<CoreStatusHost />);
        const safe = screen.getByRole('button', { name: 'Start in Safe Mode' });
        expect(hoverHint(safe)).toMatch(/plugins and worker programs held back/);
        fireEvent.click(safe);
        expect(invoke).toHaveBeenLastCalledWith('core_engine_restart', { safe: true });
        fireEvent.click(screen.getByRole('button', { name: 'Start the engine again' }));
        expect(invoke).toHaveBeenLastCalledWith('core_engine_restart', undefined);
        unmount();

        useCoreRuntime.setState({ status: 'live', engine: runningSafe });
        render(<CoreStatusHost />);
        expect(screen.getByText('Safe Mode')).toBeTruthy();
        expect(screen.getByText('Plugins and worker programs are off.')).toBeTruthy();
        // The why is on hover, not in the banner.
        expect(hoverHint(screen.getByRole('complementary', { name: 'Engine connection' }))).toMatch(/Song\.oj plays with its plugins and worker programs held back/);
        expect(screen.queryByRole('button', { name: 'Start in Safe Mode' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Start normally' }));
        expect(invoke).toHaveBeenLastCalledWith('core_engine_restart', undefined);
    });

    it('gives way to the connection banner while the page has lost a Safe Mode engine', () => {
        useCoreRuntime.setState({ status: 'retrying', detail: 'the connection closed', engine: runningSafe });
        render(<CoreStatusHost />);
        expect(screen.getByText('Reconnecting to the engine')).toBeTruthy();
        expect(screen.queryByText('Plugins and worker programs are off.')).toBeNull();
    });

    it('asks nothing outside the desktop app', async () => {
        await expect(restartDesktopEngine(null, true)).rejects.toThrow('not in the desktop app');
    });

    it('reads a plugin node the engine holds back', () => {
        expect(parsePluginLine('g clap.org.x.gain held latency=0 blocks=0 late=0 pid=0 editor=closed confined=no "Held back in Safe Mode: Gain (X)"')).toMatchObject({
            node: 'g',
            state: 'held',
            said: 'Held back in Safe Mode: Gain (X)',
        });
    });
});
