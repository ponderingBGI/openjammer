/**
 * The issue reporter on the core: the engine's answers fill the Audio, MIDI
 * and Plugins parts, by name, with no path, patch content or collaborator.
 * Each opening reads afresh. Nothing is sent by opening it.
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
    it('names the setup’s devices and plugins, and no path, patch or collaborator', async () => {
        const engine = diagnosticEngine();
        const base = engine.reply!;
        engine.reply = (line) => (line === 'devices' ? ['output "Scarlett 2i2 USB" default=no current=yes channels=2 rate=48000 rates=48000', 'input "Built-in Mic" default=yes current=no channels=1 rate=48000 rates=48000'] : base(line));
        const session = await connectAsPage(engine, { state: 'running', patch: '/home/alice/Documents/OpenJammer/Secret Song/Secret Song.oj', door: { url: 'ws://fake', word: 'w' }, pid: 3, restarts: 1, safe: false });
        const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
        render(<IssueReporter />);
        act(() => {
            fireEvent(window, new CustomEvent('openjammer:report-issue'));
        });
        const preview = () => document.querySelector('.oj-code')?.textContent ?? '';
        await waitFor(() => expect(preview()).toContain('- Dropouts: 2 '));
        const body = preview();
        expect(body).toContain('- Engine: the core, protocol 1, live');
        expect(body).toContain('- Desktop engine: running, restarted 1 times since it last ran well');
        expect(body).toContain('- Output: “Scarlett 2i2 USB”, 48000 Hz, 2 channels');
        expect(body).toContain('  - “Built-in Mic” (default), 1 ch, 48000 Hz');
        expect(body).toContain('  - “Alice’s Keyboard”');
        expect(body).toContain('- Notes: 12 taken, 1 late (at most 2.5 ms), 0 waiting');
        expect(body).toContain('  - “Secret Synth (Maker)” (clap): running; latency 0 frames, 0 late blocks, confined');
        expect(body).toContain('- Offered: 0 shipped, 0 plugin kinds, 1 others');
        for (const secret of ['Secret Song', '/home/', 'Documents']) expect(body).not.toContain(secret);
        // Opening it sends nothing anywhere: only the local engine was asked,
        // only to read, and never who else is here.
        expect(opened).not.toHaveBeenCalled();
        const asked = engine.heard.map((h) => h.line).filter((l) => !l.startsWith('hello'));
        expect(new Set(asked)).toEqual(new Set(['patch', 'layout', 'kinds', 'audio', 'plugins', 'notes', 'devices']));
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
        expect(screen.getByRole('button', { name: 'Copy' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
        await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
        expect(preview()).toContain('- Engine: reading…');
        act(() => {
            holding = false;
            for (const take of waiting.splice(0)) take();
        });
        await waitFor(() => expect(preview()).toContain('- Dropouts: 5 '));
        expect(screen.getByRole('button', { name: 'Copy' })).not.toBeDisabled();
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
