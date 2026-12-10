/**
 * The issue reporter on the core (O7): the engine's counts and settings join
 * the snapshot, and nothing more about the computer than before: no device,
 * MIDI input or plugin names, no paths. Nothing is sent by opening it.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IssueReporter } from '../IssueReporter';
import { useLogStore } from '../../../store/logStore';
import { connectAsPage, diagnosticEngine } from '../../../core/__tests__/diagnosticEngine';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCoreRuntime } from '../../../core/coreRuntime';

beforeEach(() => _resetCoreModeForTests(true));
afterEach(() => {
    cleanup();
    _resetCoreModeForTests(undefined);
    useCoreRuntime.setState({ binding: null, status: 'idle', engine: undefined });
    useLogStore.getState().clear();
    vi.restoreAllMocks();
});

describe('IssueReporter on the core', () => {
    it('adds the engine’s counts, and no names or paths', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine, { state: 'running', patch: '/home/alice/Documents/OpenJammer/Secret Song/Secret Song.oj', door: { url: 'ws://fake', word: 'w' }, pid: 3, restarts: 1, safe: false });
        const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
        render(<IssueReporter />);
        act(() => {
            fireEvent(window, new CustomEvent('openjammer:report-issue'));
        });
        const preview = () => document.querySelector('.oj-code')?.textContent ?? '';
        await waitFor(() => expect(preview()).toContain('## Engine'));
        const body = preview();
        expect(body).toContain('- Engine: the core, protocol 1, live');
        expect(body).toContain('- Desktop engine: running, restarted 1 times since it last ran well');
        expect(body).toContain('- Sound: a sound card, 48000 Hz, 2 channels, period 256 frames, 10.0 ms ahead (asked 10.0 ms), muted no');
        expect(body).toContain('- Dropouts: 2 (480 frames of silence, longest 240 frames); longest request 1.5 ms');
        expect(body).toContain('- Notes: 12 taken, 1 late (at most 2.5 ms), 0 waiting; MIDI inputs open: 1');
        expect(body).toContain('- Plugin nodes: 1 (running 1, starting 0, stopped 0, missing 0, held back 0); late blocks 0; confined 1; patch latency 0 frames');
        expect(body).toContain('- Kinds: 0 shipped, 0 plugin kinds, 1 others');
        for (const secret of ['Scarlett', 'Alice', 'alice', 'Secret Synth', 'Secret Song', 'Maker', '/home/']) expect(body).not.toContain(secret);
        // Opening it sends nothing anywhere: only the local engine was asked, and only to read.
        expect(opened).not.toHaveBeenCalled();
        const asked = engine.heard.map((h) => h.line).filter((l) => !l.startsWith('hello'));
        expect(new Set(asked)).toEqual(new Set(['patch', 'layout', 'kinds', 'audio', 'plugins', 'notes']));
        session.close();
    });

    it('says the engine is not connected when there is none', async () => {
        render(<IssueReporter />);
        act(() => {
            fireEvent(window, new CustomEvent('openjammer:report-issue'));
        });
        await waitFor(() => expect(document.querySelector('.oj-code')?.textContent).toContain('- Engine: the core, not connected'));
        expect(screen.getByRole('dialog', { name: /report a problem/i })).toBeInTheDocument();
    });
});
