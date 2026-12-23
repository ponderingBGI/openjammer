/**
 * Claims the first screen makes, and that they are true: one latency answer
 * (HA-06: the measured one, else the tier), and "everything still works" said
 * on sight when the network is gone (HA-27).
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../audio/executor', () => ({ getExecutor: () => ({ capturePluginStates: vi.fn() }), isTauri: () => false }));

const { Topbar } = await import('../Topbar');
const { latencyTierLabel } = await import('../../../store/engineHealthStore');

afterEach(cleanup);

describe('HA-06 — one latency claim', () => {
    it('reads the MEASUREMENT when there is one', () => {
        expect(latencyTierLabel(false, 118)).toMatch(/118 ms round trip/);
        expect(latencyTierLabel(true, 3)).toMatch(/3 ms round trip/);
    });

    it('falls back to the tier — never to a promise — when nothing is measured', () => {
        expect(latencyTierLabel(false, 0)).toMatch(/15.?25/);
        expect(latencyTierLabel(false, null)).toMatch(/15.?25/);
    });

    it('never claims sub-5 ms in the browser, measured or not', () => {
        expect(latencyTierLabel(false, 2)).not.toMatch(/sub-?5|under 5/i);
        expect(latencyTierLabel(false)).not.toMatch(/sub-?5|under 5/i);
    });
});

describe('HA-27 — the offline chip says what it means, once', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: false });
    });
    afterEach(() => {
        vi.useRealTimers();
        Object.defineProperty(window.navigator, 'onLine', { configurable: true, value: true });
    });

    it('carries the reassurance the first time it appears, then shrinks', () => {
        render(<Topbar onOpenSettings={vi.fn()} />);
        expect(screen.getByText('Offline — everything still works')).toBeInTheDocument();

        act(() => { vi.advanceTimersByTime(11_000); });

        expect(screen.queryByText('Offline — everything still works')).toBeNull();
        expect(screen.getByText('Offline')).toBeInTheDocument();
    });
});
