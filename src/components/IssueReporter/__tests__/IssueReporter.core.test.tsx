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
        expect(body).toContain('- Notes: 12 taken, 1 late (at most 2.5 ms), 0 waiting; MIDI inputs found: 1');
        expect(body).toContain('- Plugin nodes: 1 (running 1, starting 0, stopped 0, missing 0, held back 0); late blocks 0; confined 1; patch latency 0 frames');
        expect(body).toContain('- Kinds: 0 shipped, 0 plugin kinds, 1 others');
        for (const secret of ['Scarlett', 'Alice', 'alice', 'Secret Synth', 'Secret Song', 'Maker', '/home/']) expect(body).not.toContain(secret);
        // Opening it sends nothing anywhere: only the local engine was asked, and only to read.
        expect(opened).not.toHaveBeenCalled();
        const asked = engine.heard.map((h) => h.line).filter((l) => !l.startsWith('hello'));
        expect(new Set(asked)).toEqual(new Set(['patch', 'layout', 'kinds', 'audio', 'plugins', 'notes']));
        session.close();
    });

    it('reads the engine afresh at each opening, and exports no old read meanwhile', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        render(<IssueReporter />);
        const preview = () => document.querySelector('.oj-code')?.textContent ?? '';
        act(() => {
            fireEvent(window, new CustomEvent('openjammer:report-issue'));
        });
        await waitFor(() => expect(preview()).toContain('- Dropouts: 2 '));
        // The engine changes; the reporter is opened again.
        const base = engine.reply!;
        engine.reply = (line) => (line === 'audio' ? base(line)!.map((l) => l.replace('underruns=2', 'underruns=5')) : base(line));
        // The engine is slow to answer this time: it takes the lines later, in order.
        const hear = engine.hear.bind(engine);
        const waiting: Array<() => void> = [];
        let holding = true;
        engine.hear = (from, line) => {
            if (holding) waiting.push(() => hear(from, line));
            else hear(from, line);
        };
        act(() => {
            fireEvent(window, new CustomEvent('openjammer:report-issue'));
        });
        // Until this opening's read is in, the old one is neither shown nor exportable.
        expect(preview()).not.toContain('- Dropouts: 2 ');
        expect(preview()).toContain('- Engine: reading…');
        expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeDisabled();
        expect(screen.getByRole('button', { name: /Open GitHub issue/ })).toBeDisabled();
        await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
        expect(preview()).toContain('- Engine: reading…');
        act(() => {
            holding = false;
            for (const take of waiting.splice(0)) take();
        });
        await waitFor(() => expect(preview()).toContain('- Dropouts: 5 '));
        expect(screen.getByRole('button', { name: 'Copy diagnostics' })).not.toBeDisabled();
        session.close();
    });

    it('reads again when the connection changes, so a closed one is never reported live', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        render(<IssueReporter />);
        const preview = () => document.querySelector('.oj-code')?.textContent ?? '';
        act(() => {
            fireEvent(window, new CustomEvent('openjammer:report-issue'));
        });
        await waitFor(() => expect(preview()).toContain('- Engine: the core, protocol 1, live'));
        session.close();
        act(() => useCoreRuntime.setState({ status: 'closed' }));
        await waitFor(() => expect(preview()).toMatch(/- Engine: the core, protocol 1, (?!live)/));
        expect(preview()).not.toContain('protocol 1, live');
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
