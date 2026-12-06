/**
 * A plugin node's own parts of its face, against a session that answers as
 * the engine would: More takes any parameter off the face that the patch does
 * not set or wire, the first ones it shows on its own too, and puts it back;
 * Learn pressed again asks the engine to stop waiting (`unlearn`) and stops
 * showing it only once the engine has answered.
 */

import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CorePluginFace } from '../CorePluginFace';
import type { CoreAnswer, CoreParam } from '../../../core/CoreSession';
import { useCoreLive } from '../../../core/coreLiveStore';
import { attachCorePlugins, useCorePlugins } from '../../../core/corePlugins';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { docFromLines, type Kind } from '../../../core/protocol';
import type { GraphNode } from '../../../engine/types';

const param = (name: string) => ({ name, flow: 'value' as const, type: 'number' as const, default: 0, min: 0, max: 1 });

/** A plugin kind with 10 parameter ports, its sound and its plumbing. */
const kind = {
    id: 'clap.test.many',
    in: [
        { name: 'audio', flow: 'stream', type: 'audio' },
        ...Array.from({ length: 10 }, (_, i) => param(`level_${i + 1}`)),
        param('ramp'),
        { name: 'more', flow: 'value', type: 'text' },
        { name: 'state', flow: 'value', type: 'bytes' },
    ],
    out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    plugin: { id: 'test.many', name: 'Test Many', vendor: 'Openjammer', format: 'clap', instrument: false, installed: true },
} as unknown as Kind;

const PARAMS: CoreParam[] = Array.from({ length: 10 }, (_, i) => ({ index: i, name: `level_${i + 1}`, port: true }));
const node = { id: 'm', type: 'core', position: { x: 0, y: 0 }, data: {} } as unknown as GraphNode;

type Listener = (...args: unknown[]) => void;
let listeners: Map<string, Set<Listener>>;
let asked: string[];
let answer: (line: string) => Promise<CoreAnswer>;
let off: () => void;

const said = (event: string, ...args: unknown[]) => {
    for (const listener of listeners.get(event) ?? []) listener(...args);
};
const ok: CoreAnswer = { ok: true, lines: [], reasons: [] };

beforeEach(() => {
    listeners = new Map();
    asked = [];
    answer = async () => ok;
    const patch = docFromLines(['node m clap.test.many level_2=0.5']);
    const session = {
        patch,
        kinds: new Map([[kind.id, kind]]),
        on: (event: string, listener: Listener) => {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(listener);
            return () => listeners.get(event)!.delete(listener);
        },
        request: (line: string) => {
            asked.push(line);
            return answer(line);
        },
        params: async () => PARAMS,
    };
    useCoreRuntime.setState({ binding: { session } as never, status: 'live' });
    useCoreLive.setState({ plugins: { m: { node: 'm', kind: kind.id, state: 'running', latency: 0, late: 0, editor: true, confined: true, said: 'Test Many' } } });
    off = attachCorePlugins(session as never);
});

afterEach(() => {
    cleanup();
    off();
    useCoreLive.setState({ plugins: {} });
    useCoreRuntime.setState({ binding: null, status: 'idle' });
});

/** The rows of the More list, by where they are. */
function lists() {
    const names = (label: string) => {
        const list = screen.queryByRole('list', { name: label });
        return list ? within(list).getAllByRole('listitem').map((row) => row.getAttribute('data-plugin-param')) : [];
    };
    return { on: names('On the node'), off: names('Not on the node') };
}

describe('CorePluginFace', () => {
    it('takes one of the first parameters off the face and puts it back', async () => {
        render(<CorePluginFace node={node} kind={kind} driven={{ level_3: 'lfo.value' }} />);
        fireEvent.click(screen.getByRole('button', { name: /More/ }));
        await screen.findByRole('list', { name: 'On the node' });
        expect(lists().on).toEqual(['level_1', 'level_2', 'level_3', 'level_4', 'level_5', 'level_6']);

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Take Level 1 off the node' }));
        });
        expect(lists().on).not.toContain('level_1');
        expect(lists().off).toContain('level_1');
        expect(useCorePlugins.getState().dropped).toEqual({ m: ['level_1'] });
        // Nothing to ask the engine: it is still a port, only not on the face.
        expect(asked.filter((line) => !line.startsWith('params'))).toEqual([]);

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Put Level 1 on the node' }));
        });
        expect(lists().on).toContain('level_1');
        expect(useCorePlugins.getState().dropped).toEqual({});
    });

    it('keeps a parameter the patch sets or a wire drives on the face', async () => {
        render(<CorePluginFace node={node} kind={kind} driven={{ level_3: 'lfo.value' }} />);
        fireEvent.click(screen.getByRole('button', { name: /More/ }));
        await screen.findByRole('list', { name: 'On the node' });
        expect(screen.getByRole('button', { name: 'Take Level 2 off the node' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Take Level 3 off the node' })).toBeDisabled();
        // Taken off before it was set, it is on the face all the same once it is.
        act(() => useCorePlugins.setState({ dropped: { m: ['level_2', 'level_3'] } }));
        expect(lists().on).toEqual(expect.arrayContaining(['level_2', 'level_3']));
    });

    it('asks the engine to stop learning, and stops showing it once the engine answered', async () => {
        render(<CorePluginFace node={node} kind={kind} driven={{}} />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Learn' }));
        });
        expect(asked).toContain('learn m');
        const learn = screen.getByRole('button', { name: /Touch a control/ });
        expect(learn).toHaveAttribute('aria-pressed', 'true');

        let answered: (answer: CoreAnswer) => void = () => {};
        answer = () => new Promise((resolve) => (answered = resolve));
        await act(async () => {
            fireEvent.click(learn);
        });
        expect(asked.at(-1)).toBe('unlearn m');
        // Not answered yet: still learning, and not pressed twice.
        expect(useCorePlugins.getState().learning.m).toBe(true);
        expect(screen.getByRole('button', { name: /Touch a control/ })).toBeDisabled();
        await act(async () => {
            answered({ ok: true, lines: [{ head: 'learning', rest: 'm off' }], reasons: [] });
        });
        expect(useCorePlugins.getState().learning.m).toBeUndefined();
        expect(screen.getByRole('button', { name: 'Learn' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('keeps showing it learning when the engine refuses, and stops when another client took it back', async () => {
        const refused = vi.fn();
        render(<CorePluginFace node={node} kind={kind} driven={{}} />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Learn' }));
        });
        answer = async (line) => {
            refused(line);
            return { ok: false, lines: [], reasons: ['busy'] };
        };
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /Touch a control/ }));
        });
        expect(refused).toHaveBeenCalledWith('unlearn m');
        expect(useCorePlugins.getState().learning.m).toBe(true);
        act(() => said('unlearned', 'm'));
        expect(useCorePlugins.getState().learning.m).toBeUndefined();
        expect(screen.getByRole('button', { name: 'Learn' })).toBeInTheDocument();
    });
});
