/**
 * Audio health on the core (O4): the rows are what the engine says (`audio`,
 * `plugins`, `notes`), asked while the panel is open, with the fake engine.
 */

import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AudioHealthPanel } from '../AudioHealthPanel';
import { CORE_AUDIO, connectAsPage as connect, diagnosticEngine } from '../../../core/__tests__/diagnosticEngine';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCoreRuntime } from '../../../core/coreRuntime';

function open(): void {
    act(() => window.dispatchEvent(new CustomEvent('openjammer:toggle-audio-health')));
}

const row = (label: string) => screen.getByText(label).closest('.ah-row') as HTMLElement;

beforeEach(() => _resetCoreModeForTests(true));
afterEach(() => {
    cleanup();
    _resetCoreModeForTests(undefined);
    useCoreRuntime.setState({ binding: null, status: 'idle', engine: undefined });
});

describe('Audio health on the core', () => {
    it('shows what the engine says of its card, notes and plugins', async () => {
        const engine = diagnosticEngine();
        const session = await connect(engine);
        render(<AudioHealthPanel />);
        open();
        await waitFor(() => expect(screen.getByText('Dropouts')).toBeTruthy());
        expect(within(row('Audio engine')).getByText('playing')).toBeTruthy();
        expect(within(row('Latency')).getByText('10 ms (excellent)')).toBeTruthy();
        expect(within(row('Sample rate')).getByText('48 kHz')).toBeTruthy();
        expect(within(row('Output device')).getByText('Scarlett 2i2 USB')).toBeTruthy();
        expect(within(row('Dropouts')).getByText('2 (10 ms of silence)')).toBeTruthy();
        expect(within(row('Notes')).getByText('1 of 12 late, up to 2.5 ms')).toBeTruthy();
        expect(within(row('Plugins')).getByText('1 running')).toBeTruthy();
        // A dropout is worth a word, not an alarm.
        expect(screen.getByText('Playable, with room to improve')).toBeTruthy();
        // The old engine's isolation row says nothing about the core.
        expect(screen.queryByText('Cross-origin isolation')).toBeNull();
        // Only reads: nothing is changed by looking (the session's own load reads the patch, its layout and kinds).
        const asked = engine.heard.map((h) => h.line).filter((l) => !l.startsWith('hello'));
        expect(new Set(asked)).toEqual(new Set(['patch', 'layout', 'kinds', 'audio', 'plugins', 'notes']));
        session.close();
    });

    it('says when it runs in Safe Mode', async () => {
        const engine = diagnosticEngine();
        engine.reply = (line) => (line === 'audio' ? [`audio ${CORE_AUDIO.replace('underruns=2', 'underruns=0')}`] : line === 'plugins' ? ['plugin g clap.org.x.gain held latency=0 blocks=0 late=0 pid=0 editor=closed confined=no "Held back in Safe Mode: Gain"', 'latency 0'] : line === 'notes' ? ['notes taken=0 late=0 most_late_ms=0.0 waiting=0'] : null);
        const session = await connect(engine, { state: 'running', patch: '/p/a.oj', door: { url: 'ws://fake', word: 'w' }, pid: 1, restarts: 0, safe: true });
        render(<AudioHealthPanel />);
        open();
        await waitFor(() => expect(screen.getByText('Running in Safe Mode')).toBeTruthy());
        expect(within(row('Safe Mode')).getByText('on')).toBeTruthy();
        expect(within(row('Plugins')).getByText('1 held back')).toBeTruthy();
        session.close();
    });

    it('says the engine is not connected rather than guessing', async () => {
        useCoreRuntime.setState({ binding: null, status: 'closed' });
        render(<AudioHealthPanel />);
        open();
        await waitFor(() => expect(screen.getByText('The engine is not connected')).toBeTruthy());
        expect(within(row('Audio engine')).getByText('not connected')).toBeTruthy();
    });
});
