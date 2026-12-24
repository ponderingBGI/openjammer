/** A job of the computer's own is held back with one press, and only by one. */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useCoreLive } from '../../../core/coreLiveStore';
import { parseAudioLine } from '../../../core/coreLive';
import { useHeldJobs } from '../../../core/heldJobs';
import { CoreAudioChip } from '../../CoreStatus/CoreAudioChip';
import { HeldJobRows } from '../HeldJobRows';

/** An app that holds back what it is asked to, or refuses it. */
function app(refuses?: string, runs = true) {
    const held: string[] = [];
    const invoke = vi.fn(async (command: string, args?: { timer?: string; known?: string[] }) => {
        if (command === 'jobs_held') return { held: [...held], free: runs ? args!.known!.filter((timer) => !held.includes(timer)) : [] };
        if (refuses) throw refuses;
        held.push(args!.timer!);
        return null;
    });
    vi.stubGlobal('__TAURI__', { core: { invoke }, event: { listen: async () => () => undefined } });
    return Object.assign(invoke, { ends: () => void held.splice(0) });
}

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    localStorage.clear();
    act(() => {
        useHeldJobs.setState({ known: [], held: [], free: [], asking: null, refused: null });
        useCoreLive.setState({ audio: null, audioKnown: false });
    });
});

describe('HeldJobRows', () => {
    it('holds the job back that ran at the last gap, and remembers it', async () => {
        const invoke = app();
        render(<HeldJobRows job="snapper-cleanup" />);
        expect(invoke).not.toHaveBeenCalled();
        fireEvent.click(screen.getByRole('button', { name: 'Hold it back' }));
        await waitFor(() => expect(screen.getByText('waits until you close')).toBeTruthy());
        expect(invoke).toHaveBeenCalledWith('job_hold', { timer: 'snapper-cleanup.timer' });
        expect(JSON.parse(localStorage.getItem('oj-held-jobs')!)).toEqual(['snapper-cleanup']);
    });

    it('says why it could not, and can be asked again', async () => {
        app('this computer did not allow it');
        render(<HeldJobRows job="snapper-cleanup" />);
        fireEvent.click(screen.getByRole('button', { name: 'Hold it back' }));
        await waitFor(() => expect(screen.getByText('this computer did not allow it')).toBeTruthy());
        expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Hold it back' }).disabled).toBe(false);
        expect(localStorage.getItem('oj-held-jobs')).toBeNull();
    });

    it('is not there without the desktop app', () => {
        const { container } = render(<HeldJobRows job="snapper-cleanup" />);
        expect(container.textContent).toBe('');
    });

    it('is offered again in the next set before it stops the sound, until it is let run', async () => {
        const invoke = app();
        act(() => {
            useHeldJobs.setState({ known: ['snapper-cleanup'] });
            useCoreLive.setState({ audio: parseAudioLine('device="M4 (USB)" rate=48000 underruns=0 silent=0'), audioKnown: true });
        });
        render(<><CoreAudioChip /><HeldJobRows /></>);
        await waitFor(() => expect(screen.getByTestId('core-audio').textContent).toBe('snapper-cleanup can stop the sound'));
        expect(invoke).not.toHaveBeenCalledWith('job_hold', expect.anything());
        fireEvent.click(screen.getByRole('button', { name: 'Let it run' }));
        expect(screen.queryByTestId('core-audio')).toBeNull();
        expect(screen.queryByText('snapper-cleanup')).toBeNull();
    });

    it('says so when a job runs again after half a day, and offers none that this computer no longer has', async () => {
        vi.useFakeTimers();
        try {
            const invoke = app();
            act(() => useHeldJobs.setState({ known: ['snapper-cleanup'] }));
            const { unmount } = render(<HeldJobRows />);
            await act(() => vi.advanceTimersByTimeAsync(1));
            fireEvent.click(screen.getByRole('button', { name: 'Hold it back' }));
            await act(() => vi.advanceTimersByTimeAsync(1));
            expect(screen.getByText('waits until you close')).toBeTruthy();
            invoke.ends();
            await act(() => vi.advanceTimersByTimeAsync(60_000));
            expect(screen.getByRole('button', { name: 'Hold it back' })).toBeTruthy();
            unmount();
            app(undefined, false);
            render(<HeldJobRows />);
            await act(() => vi.advanceTimersByTimeAsync(1));
            expect(screen.queryByText('snapper-cleanup')).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });
});
