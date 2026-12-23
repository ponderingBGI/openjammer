/**
 * View, Pause loopers on the core: it holds every looper of the served patch
 * through the session (`fire <node>.pause`), says Resume loopers while the
 * engine says one is held, and lets the held ones go on (`fire <node>.play`).
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppMenuBar } from '../AppMenuBar';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { CoreValueHub } from '../../../core/coreValues';
import { docFromLines } from '../../../core/protocol';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../../audio/executor', () => ({ getExecutor: () => ({ capturePluginStates: vi.fn() }), isTauri: () => false }));

const fire = vi.fn(async (_ref: string) => ({ ok: true, lines: [], reasons: [] }));
const frames: Array<() => void> = [];
let say: (ref: string, value: string) => void = () => {};

beforeEach(() => {
    _resetCoreModeForTests(true);
    const values = new Map<string, string>();
    const listeners = new Set<(ref: string, value: string) => void>();
    say = (ref, value) => {
        values.set(ref, value);
        for (const listener of listeners) listener(ref, value);
    };
    const session = {
        values,
        patch: docFromLines(['node a audio.looper', 'node b audio.looper', 'node out audio.out', 'node g group.1']),
        on: (_event: string, listener: (ref: string, value: string) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        watch: vi.fn(async () => ({ ok: true, lines: [], reasons: [] })),
        unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
        fire,
        kinds: new Map([['group.1', { id: 'group.1', in: [], out: [], patch: true }]]),
        insides: new Map<string, { patch: ReturnType<typeof docFromLines>; layout: ReturnType<typeof docFromLines> }>(),
        readInside: vi.fn(async (kind: string) => {
            const read = { patch: docFromLines(['node inner audio.looper']), layout: docFromLines([]) };
            session.insides.set(kind, read);
            return read;
        }),
        status: 'live',
    };
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], (flush) => void frames.push(flush));
    useCoreRuntime.setState({ hub, binding: { session } as never, status: 'live' });
});

afterEach(() => {
    cleanup();
    fire.mockClear();
    frames.length = 0;
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
    _resetCoreModeForTests();
});

function openView() {
    fireEvent.click(screen.getByRole('button', { name: /^View/ }));
}

describe('Pause loopers on the core', () => {
    it('holds every looper and then lets the held ones go on', async () => {
        render(<AppMenuBar />);
        openView();
        await act(async () => {
            fireEvent.click(screen.getByText('Pause loopers'));
        });
        expect(fire.mock.calls).toEqual([['a.pause'], ['b.pause'], ['g/inner.pause']]);
        // The engine says both are held: the item offers to resume.
        act(() => {
            say('a.state', '6');
            say('b.state', '6');
            say('g/inner.state', '6');
            for (const flush of frames.splice(0)) flush();
        });
        openView();
        fire.mockClear();
        await act(async () => {
            fireEvent.click(screen.getByText('Resume loopers'));
        });
        expect(fire.mock.calls).toEqual([['a.play'], ['b.play'], ['g/inner.play']]);
    });
});
