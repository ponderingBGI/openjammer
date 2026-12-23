/** "Everything still works" is said on sight when the network is gone (HA-27). */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const { Topbar } = await import('../Topbar');

afterEach(cleanup);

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
        render(<Topbar />);
        expect(screen.getByText('Offline — everything still works')).toBeInTheDocument();

        act(() => { vi.advanceTimersByTime(11_000); });

        expect(screen.queryByText('Offline — everything still works')).toBeNull();
        expect(screen.getByText('Offline')).toBeInTheDocument();
    });
});
