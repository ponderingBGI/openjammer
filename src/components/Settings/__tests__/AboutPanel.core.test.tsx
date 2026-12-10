/**
 * About on the core (G5): which engine plays and the kinds it offers, from the
 * session's `kinds`; Safe Mode said when the desktop app runs it so.
 */

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AboutPanel } from '../AboutPanel';
import { connectAsPage, diagnosticEngine } from '../../../core/__tests__/diagnosticEngine';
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
        expect(screen.getByText('The core (protocol 1), connected, in Safe Mode.')).toBeTruthy();
        expect(screen.getByText('0 shipped, 0 plugins, 1 of your own: the building blocks you can add to the canvas.')).toBeTruthy();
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
