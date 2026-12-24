/**
 * The connection and the refusals on screen: the banner for each state, the
 * toast for each notice, and the new door a person pastes after a restart.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { CoreStatusHost } from '../../components/CoreStatus/CoreStatusHost';
import type { CoreGraphBinding, CoreNotice } from '../coreGraph';
import { useCoreRuntime } from '../coreRuntime';
import { noticeToast, parseDoor, statusView } from '../coreStatusView';
import { claimFailures, claimSwap } from '../corePictures';

afterEach(() => {
    cleanup();
    useCoreRuntime.setState({ binding: null, status: 'idle', detail: undefined });
    vi.clearAllMocks();
});

describe('what the screen says', () => {
    it('says nothing while live, and what is happening otherwise', () => {
        expect(statusView('live')).toBeNull();
        expect(statusView('retrying', 'the engine went away')).toMatchObject({ tone: 'warning', title: 'Reconnecting to the engine', message: expect.stringMatching(/^The engine went away\. Trying again/) });
        expect(statusView('refused')).toMatchObject({ tone: 'danger', askForDoor: true });
    });

    it('reads a new door from the .ws line, a link, or a word alone, on this computer only', () => {
        expect(parseDoor('ws://127.0.0.1:41234 abc123')).toEqual({ url: 'ws://127.0.0.1:41234', word: 'abc123' });
        expect(parseDoor('http://localhost:4173/?core=1&engine=127.0.0.1:5000#w0rd')).toEqual({ url: 'ws://127.0.0.1:5000', word: 'w0rd' });
        expect(parseDoor('  deadbeef ')).toEqual({ word: 'deadbeef' });
        expect(parseDoor('ws://10.0.0.2:41234 abc')).toBeNull();
        expect(parseDoor('')).toBeNull();
    });

    it('makes a toast of a refusal, a failing node and a problem, one slot per reason', () => {
        expect(noticeToast({ level: 'refused', text: 'lfo.value is a number', node: 'lp' })).toEqual({ kind: 'error', id: 'core-refused:lfo.value is a number', title: 'The engine refused that edit (lp)', description: 'Lfo.value is a number' });
        // An undo this page held back is not the engine's refusal.
        expect(noticeToast({ level: 'conflict', text: 'Not undone: osc.freq was changed elsewhere since' })).toEqual({ kind: 'warning', id: 'core-conflict:Not undone: osc.freq was changed elsewhere since', title: 'Changed elsewhere since', description: 'Not undone: osc.freq was changed elsewhere since' });
        expect(noticeToast({ level: 'failed', text: 'ran out of time', node: 'osc' })?.id).toBe('core-failed:osc');
        expect(noticeToast({ level: 'print', text: 'hi' })).toBeNull();
        // A card is called what it says on the canvas; one that is not there keeps the name the engine has.
        const called = (node: string) => (node === 'r' ? 'Recorder' : undefined);
        expect(noticeToast({ level: 'problem', text: "the recording of node 'r' was cut short: the first 0:08 is kept" }, called)?.description).toBe('The recording of Recorder was cut short: the first 0:08 is kept');
        expect(noticeToast({ level: 'failed', text: "node 'r' ran out of time, and node 'x' too", node: 'r' }, called)).toMatchObject({ id: 'core-failed:r', title: 'A node is failing (Recorder)', description: "Recorder ran out of time, and node 'x' too" });
        // The Bench says it, with Restart: not a toast as well.
        expect(noticeToast({ level: 'stopped', text: 'its plugin host ended', node: 'verb' })).toBeNull();
    });
});

describe('CoreStatusHost', () => {
    function fakeBinding() {
        let listener: ((notice: CoreNotice) => void) | null = null;
        const retarget = vi.fn(() => Promise.resolve());
        const binding = {
            session: { url: 'ws://127.0.0.1:41234', retarget },
            onNotice: (l: (notice: CoreNotice) => void) => {
                listener = l;
                return () => {};
            },
        } as unknown as CoreGraphBinding;
        return { binding, retarget, say: (notice: CoreNotice) => listener?.(notice) };
    }

    it('shows a refused edit as a toast', () => {
        const fake = fakeBinding();
        useCoreRuntime.setState({ binding: fake.binding, status: 'live' });
        render(<CoreStatusHost />);
        expect(screen.queryByRole('complementary', { name: 'Engine connection' })).toBeNull();
        fake.say({ level: 'refused', text: 'osc.level must be at most 1', node: 'osc' });
        expect(toasts.error).toHaveBeenCalledWith('The engine refused that edit (osc)', expect.objectContaining({ id: 'core-refused:osc.level must be at most 1' }));
    });

    it('leaves a Picture card\'s failures and its refused swap to the card, and toasts the rest', () => {
        const fake = fakeBinding();
        useCoreRuntime.setState({ binding: fake.binding, status: 'live' });
        render(<CoreStatusHost />);
        const unclaim = claimFailures('gen');
        const unswap = claimSwap('gen');
        fake.say({ level: 'failed', text: "node 'gen' failed a job: the worker failed: HTTP 429", node: 'gen' });
        fake.say({ level: 'refused', text: "the engine does not know the kind 'picture.nothing'", node: 'gen' });
        expect(toasts.error).not.toHaveBeenCalled();
        expect(toasts.warning).not.toHaveBeenCalled();
        unswap();
        // Another refusal on that node, not a swap: a toast, as for any node.
        fake.say({ level: 'refused', text: 'gen.wait must be at most 590', node: 'gen' });
        expect(toasts.error).toHaveBeenCalledTimes(1);
        unclaim();
    });

    it('asks for the new door after a restart, and reconnects to it', () => {
        const fake = fakeBinding();
        useCoreRuntime.setState({ binding: fake.binding, status: 'refused' });
        render(<CoreStatusHost />);
        expect(screen.getByText('The engine did not take this page’s word')).toBeTruthy();
        const field = screen.getByLabelText('New engine door');
        fireEvent.change(field, { target: { value: 'not a door!' } });
        fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
        expect(fake.retarget).not.toHaveBeenCalled();
        expect(field.getAttribute('aria-invalid')).toBe('true');
        fireEvent.change(field, { target: { value: 'ws://127.0.0.1:41999 n3wword' } });
        fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
        expect(fake.retarget).toHaveBeenCalledWith({ url: 'ws://127.0.0.1:41999', word: 'n3wword' });
        expect(window.location.search).toBe('?core=1&engine=127.0.0.1:41999');
        expect(window.location.hash).toBe('#n3wword');
    });

    it('offers the new door while it keeps retrying, for an engine started again on another port', () => {
        const fake = fakeBinding();
        useCoreRuntime.setState({ binding: fake.binding, status: 'retrying', detail: 'the engine is not answering' });
        render(<CoreStatusHost />);
        expect(screen.getByText('Reconnecting to the engine')).toBeTruthy();
        fireEvent.change(screen.getByLabelText('New engine door'), { target: { value: 'ws://127.0.0.1:42000 fr3sh' } });
        fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
        expect(fake.retarget).toHaveBeenCalledWith({ url: 'ws://127.0.0.1:42000', word: 'fr3sh' });
    });

    it('says why when the switch is on but the address cannot be used, with no engine to talk to', () => {
        useCoreRuntime.setState({ binding: null, status: 'closed', detail: 'core=1 needs engine=<address of the WebSocket door> (from <patch>.ws)' });
        render(<CoreStatusHost />);
        expect(screen.getByText('Not connected to the engine')).toBeTruthy();
        expect(screen.getByText(/needs engine=/)).toBeTruthy();
        expect(screen.queryByLabelText('New engine door')).toBeNull();
    });
});
