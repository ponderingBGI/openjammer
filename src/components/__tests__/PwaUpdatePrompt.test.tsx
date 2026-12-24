/** PwaUpdatePrompt: a new version is taken by itself only while nothing sounds; else it waits in the top bar. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';

const updateSW = vi.fn();
let needRefresh = false;
vi.mock('../../hooks/usePWA', () => ({ useServiceWorker: () => ({ needRefresh, updateServiceWorker: updateSW }) }));

import { PwaUpdatePrompt } from '../PwaUpdatePrompt';
import { useWebProject } from '../../core/web/webProjectStore';

beforeEach(() => {
    vi.useFakeTimers();
    updateSW.mockClear();
    needRefresh = false;
    useWebProject.setState({ sounding: false, update: null });
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('PwaUpdatePrompt', () => {
    it('takes a new version by itself while nothing sounds', () => {
        needRefresh = true;
        render(<PwaUpdatePrompt />);
        expect(updateSW).not.toHaveBeenCalled(); // the page settles first
        act(() => { vi.advanceTimersByTime(1600); });
        expect(updateSW).toHaveBeenCalledTimes(1);
        expect(useWebProject.getState().update).toBeNull();
    });

    it('never reloads a page that plays: the person takes it, or it is taken once the sound stopped', () => {
        needRefresh = true;
        useWebProject.setState({ sounding: true });
        render(<PwaUpdatePrompt />);
        act(() => { vi.advanceTimersByTime(5000); });
        expect(updateSW).not.toHaveBeenCalled();
        useWebProject.getState().update!();
        expect(updateSW).toHaveBeenCalledTimes(1);
        act(() => { useWebProject.setState({ sounding: false }); });
        expect(useWebProject.getState().update).toBeNull();
        act(() => { vi.advanceTimersByTime(1600); });
        expect(updateSW).toHaveBeenCalledTimes(2);
    });

    it('offers nothing when there is no new version', () => {
        useWebProject.setState({ sounding: true });
        render(<PwaUpdatePrompt />);
        act(() => { vi.advanceTimersByTime(5000); });
        expect(updateSW).not.toHaveBeenCalled();
        expect(useWebProject.getState().update).toBeNull();
    });
});
