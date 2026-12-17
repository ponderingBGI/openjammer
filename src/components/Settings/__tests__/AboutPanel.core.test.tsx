/**
 * About on the core (G5): which engine plays and the kinds it offers, from the
 * session's `kinds`; Safe Mode said when the desktop app runs it so.
 */

import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AboutPanel } from '../AboutPanel';
import { connectAsPage, diagnosticEngine } from '../../../core/__tests__/diagnosticEngine';
import { LFO } from '../../../core/__tests__/fakeEngine';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { countKinds } from '../../../core/coreHealth';
import type { Kind } from '../../../core/protocol';

beforeEach(() => _resetCoreModeForTests(true));
afterEach(() => {
    cleanup();
    _resetCoreModeForTests(undefined);
    useCoreRuntime.setState({ binding: null, status: 'idle', engine: undefined });
});

describe('About on the core', () => {
    it('names the engine and counts its kinds', async () => {
        const session = await connectAsPage(diagnosticEngine(), { state: 'running', patch: '/p/a.oj', door: { url: 'ws://fake', word: 'w' }, pid: 1, restarts: 0, safe: true });
        await session.loadKinds();
        render(<AboutPanel />);
        expect(screen.getByText('Core, protocol 1, connected, Safe Mode.')).toBeTruthy();
        expect(screen.getByText('0 shipped, 0 plugins, 1 of your own')).toBeTruthy();
        session.close();
    });

    it('counts the kinds again when the session reads them again', async () => {
        const engine = diagnosticEngine();
        const session = await connectAsPage(engine);
        await session.loadKinds();
        render(<AboutPanel />);
        expect(screen.getByText('0 shipped, 0 plugins, 1 of your own')).toBeTruthy();
        // A kind of the person's own is added; the kinds are read again while About is open.
        const base = engine.reply!;
        engine.reply = (line) => (line === 'kinds' ? [`kind ${LFO}`, `kind ${LFO.replace('"ctl.lfo"', '"my.wobble"')}`] : base(line));
        await act(async () => {
            await session.loadKinds();
        });
        await waitFor(() => expect(screen.getByText('0 shipped, 0 plugins, 2 of your own')).toBeTruthy());
        session.close();
    });

    it('counts shipped kinds, plugins and the rest apart', () => {
        const kind = (id: string, more: Partial<Kind>): [string, Kind] => [id, { id, dir: null, in: [], out: [], ...more }];
        const kinds = new Map([
            kind('audio.sine', { shipped: true }),
            kind('ctl.lfo', { shipped: true }),
            kind('clap.x', { plugin: { format: 'clap', id: 'x', name: 'X', vendor: 'V', instrument: false } as Kind['plugin'] }),
            kind('my.kind', {}),
        ]);
        expect(countKinds(kinds)).toEqual({ shipped: 2, plugins: 1, other: 1 });
    });

    it('shows nothing of the core outside it', () => {
        _resetCoreModeForTests(false);
        render(<AboutPanel />);
        expect(screen.queryByText('Sound engine')).toBeNull();
    });
});
