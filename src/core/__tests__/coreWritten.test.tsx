/**
 * A node of a written kind on screen: what the engine's lines say of it, its
 * one pill (Allow in the desktop app, Doesn't build, Stopped, or nothing),
 * its source in place of its face, and no toast for what the node says itself.
 */

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { CoreStatusHost } from '../../components/CoreStatus/CoreStatusHost';
import { CoreNodePill, CoreWrittenSource } from '../../components/Nodes/CoreWritten';
import { leaveInside, nodeKeys } from '../../components/Nodes/selectedNodeKeys';
import type { GraphNode } from '../../engine/types';
import type { CoreGraphBinding, CoreNotice } from '../coreGraph';
import { useCoreRuntime } from '../coreRuntime';
import type { Kind } from '../protocol';
import {
    buildClaimed,
    buildError,
    claimBuild,
    claimStop,
    failureClaimed,
    failureOf,
    forgetBuild,
    heardAllowed,
    heardFailure,
    heardProblem,
    problemOf,
    showSource,
    useCoreWritten,
} from '../coreWritten';

const PROBLEM = "kind 'made.wob' did not compile: kind.sig line 2, column 24: there is no 'cutof': it is not a port of kind.oj, nor bound above";
const WAITS = "node 'w' waits: kind 'made.wob' was written (its kind.sig) and runs only once this version of it is allowed. If you trust it, allow it with: oj grant made.wob";
const BROKEN = "node 'w' waits: kind 'made.wob' did not compile: kind.sig line 1, column 16: a number, a name or '(' comes here, not the end of the line";
const STOPPED = "node 'w' was silenced: it ran for longer than the 0.005 s one run may take";

const PORTS = 'kind made.wob\nin  audio stream\nin  rate value default=2 min=0.1 max=20\nout audio stream fail=bypass\n';
const SOURCE = 'let lfo = sine(rate)\naudio = lowpass(audio, cutof * lfo, 2)\n';

const wob = (more: Partial<Kind> = {}): Kind => ({
    id: 'made.wob',
    dir: null,
    in: [{ name: 'audio', flow: 'stream', type: 'audio' }, { name: 'rate', flow: 'value', type: 'number', default: 2, min: 0.1, max: 20 }],
    out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    written: true,
    allowed: false,
    ...more,
} as Kind);

const node = { id: 'w', type: 'effect', category: 'effects', position: { x: 0, y: 0 }, data: {}, ports: [], parentId: null, childIds: [] } as unknown as GraphNode;

/** The desktop app as the page sees it: every command recorded, answered by `answer`. */
function desktop(answer: (command: string, args?: Record<string, unknown>) => unknown = () => null) {
    const asked: Array<{ command: string; args?: Record<string, unknown> }> = [];
    (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
        core: {
            invoke: (command: string, args?: Record<string, unknown>) => {
                asked.push({ command, args });
                try {
                    return Promise.resolve(answer(command, args));
                } catch (error) {
                    return Promise.reject(error);
                }
            },
        },
        event: { listen: async () => () => {} },
    };
    return asked;
}

beforeEach(() => {
    useCoreWritten.setState({ broken: {}, waiting: {}, stopped: {}, source: null });
});

afterEach(() => {
    cleanup();
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    useCoreRuntime.setState({ binding: null, status: 'idle', detail: undefined });
    vi.clearAllMocks();
});

describe('what the engine says of a written kind', () => {
    it('reads the compiler\'s sentence with its place', () => {
        expect(problemOf(PROBLEM)).toEqual({ kind: 'made.wob', error: { text: PROBLEM.slice(PROBLEM.indexOf('kind.sig')), line: 2, column: 24, why: "there is no 'cutof': it is not a port of kind.oj, nor bound above" } });
        expect(buildError('kind.oj line 2: nope')).toEqual({ text: 'kind.oj line 2: nope', why: 'kind.oj line 2: nope' });
        // Another kind's build, and any other problem, is not a written kind's.
        expect(problemOf("kind 'audio.lp' did not compile: x")).toBeNull();
        expect(problemOf('the sound device: gone')).toBeNull();
    });

    it('reads a node that waits, one whose kind does not build, and one stopped at run time', () => {
        expect(failureOf(WAITS)).toEqual({ node: 'w', what: 'waits', kind: 'made.wob' });
        expect(failureOf(BROKEN)).toMatchObject({ node: 'w', what: 'broken', kind: 'made.wob', error: { line: 1, column: 16 } });
        expect(failureOf(STOPPED)).toEqual({ node: 'w', what: 'stopped', reason: 'it ran for longer than the 0.005 s one run may take' });
        expect(failureOf("node 'gen' failed a job: HTTP 429")).toBeNull();
        expect(failureOf("node 'p' waits: kind 'picture.codex' runs a worker")).toBeNull();
    });

    it('keeps what was said per kind and per node, until a new version or a grant', () => {
        heardProblem(PROBLEM);
        expect(useCoreWritten.getState().broken['made.wob']).toMatchObject({ line: 2 });
        // A node waits for a grant: this version builds.
        heardFailure(WAITS);
        expect(useCoreWritten.getState()).toMatchObject({ broken: {}, waiting: { 'made.wob': true } });
        heardFailure(STOPPED);
        expect(useCoreWritten.getState().stopped).toEqual({ w: 'it ran for longer than the 0.005 s one run may take' });
        heardAllowed('made.wob', () => ['w']);
        expect(useCoreWritten.getState()).toMatchObject({ waiting: {}, stopped: {} });
        heardFailure(BROKEN);
        forgetBuild('made.wob');
        expect(useCoreWritten.getState().broken).toEqual({});
    });
});

describe('the toasts a written node makes unnecessary', () => {
    function fakeBinding() {
        let listener: ((notice: CoreNotice) => void) | null = null;
        const binding = {
            session: { url: 'ws://127.0.0.1:1', retarget: vi.fn() },
            onNotice: (l: (notice: CoreNotice) => void) => {
                listener = l;
                return () => {};
            },
        } as unknown as CoreGraphBinding;
        return { binding, say: (notice: CoreNotice) => listener?.(notice) };
    }

    it('says no build failure, wait or stop that a node on screen says, and every other', () => {
        const fake = fakeBinding();
        useCoreRuntime.setState({ binding: fake.binding, status: 'live' });
        render(<CoreStatusHost />);
        fake.say({ level: 'problem', text: PROBLEM });
        fake.say({ level: 'failed', text: STOPPED, node: 'w' });
        expect(toasts.warning).toHaveBeenCalledTimes(2);
        const unbuild = claimBuild('made.wob');
        const unstop = claimStop('w');
        expect(buildClaimed(PROBLEM)).toBe(true);
        expect(failureClaimed(WAITS) && failureClaimed(BROKEN) && failureClaimed(STOPPED)).toBe(true);
        fake.say({ level: 'problem', text: PROBLEM });
        fake.say({ level: 'failed', text: WAITS, node: 'w' });
        fake.say({ level: 'failed', text: STOPPED, node: 'w' });
        expect(toasts.warning).toHaveBeenCalledTimes(2);
        // Another node's, and another problem, still are.
        fake.say({ level: 'failed', text: "node 'x' was silenced: its kind failed (trap)", node: 'x' });
        fake.say({ level: 'problem', text: 'the sound device: gone' });
        expect(toasts.warning).toHaveBeenCalledTimes(4);
        unbuild();
        unstop();
        expect(buildClaimed(PROBLEM)).toBe(false);
    });
});

describe('the one pill', () => {
    it('is Allow in the desktop app while this version is not allowed: pressing it, or Enter, asks the app, and nothing else', async () => {
        const asked = desktop(() => 'yes');
        render(<CoreNodePill nodeId="w" kind={wob()} />);
        const allow = screen.getByRole('button', { name: 'w: Allow' });
        expect(allow.className).toContain('oj-status-pill');
        expect(allow.getAttribute('data-written')).toBe('allow');
        fireEvent.click(allow);
        await waitFor(() => expect(asked).toEqual([{ command: 'core_allow_written', args: { kind: 'made.wob' } }]));
        await waitFor(() => expect(allow.getAttribute('aria-disabled')).toBeNull());
        // Enter on the selected node does the same.
        act(() => {
            expect(nodeKeys('w')?.enter?.()).toBe(true);
        });
        await waitFor(() => expect(asked.map((a) => a.command)).toEqual(['core_allow_written', 'core_allow_written']));
        // Never a write, never a read.
        expect(asked.some((a) => a.command !== 'core_allow_written')).toBe(false);
    });

    it('goes once the kind is allowed, and says why the app refused', async () => {
        desktop(() => {
            throw 'another kind is being asked about';
        });
        const { rerender } = render(<CoreNodePill nodeId="w" kind={wob()} />);
        fireEvent.click(screen.getByRole('button', { name: 'w: Allow' }));
        await waitFor(() => expect(screen.getByRole('button', { name: 'w: Allow' }).getAttribute('aria-describedby')).toBeTruthy());
        rerender(<CoreNodePill nodeId="w" kind={wob({ allowed: true })} />);
        expect(screen.queryByRole('button')).toBeNull();
        expect(nodeKeys('w')?.enter).toBeUndefined();
        // A new version that waits again, heard from the engine: Allow again.
        act(() => heardFailure(WAITS));
        expect(screen.getByRole('button', { name: 'w: Allow' })).toBeTruthy();
    });

    it('goes when the engine\'s kinds say allowed, without the card being drawn again', () => {
        desktop();
        const kinds = new Map<string, Kind>([['made.wob', wob()]]);
        const heard = new Set<() => void>();
        const session = { kinds, patch: { nodes: new Map() }, on: (_event: string, fn: () => void) => (heard.add(fn), () => heard.delete(fn)) };
        useCoreRuntime.setState({ binding: { session } as unknown as CoreGraphBinding });
        render(<CoreNodePill nodeId="w" kind={wob()} />);
        expect(screen.getByRole('button', { name: 'w: Allow' })).toBeTruthy();
        kinds.set('made.wob', wob({ allowed: true }));
        act(() => heard.forEach((fn) => fn()));
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('is nothing outside the desktop app: the node does not sound, and says nothing', () => {
        const { container } = render(<CoreNodePill nodeId="w" kind={wob()} />);
        expect(container.textContent).toBe('');
        expect(nodeKeys('w')?.enter).toBeUndefined();
        expect(nodeKeys('w')?.inside).toBeUndefined();
    });

    it('is Doesn\'t build while the version on disk does not compile: pressing it shows the source', () => {
        desktop();
        heardProblem(PROBLEM);
        render(<CoreNodePill nodeId="w" kind={wob()} />);
        const pill = screen.getByRole('button', { name: 'w: Doesn’t build' });
        expect(pill.textContent).toBe('Doesn’t build');
        expect(pill.className).toContain('oj-status-pill--bad');
        fireEvent.click(pill);
        expect(useCoreWritten.getState().source).toBe('w');
    });

    it('is Stopped when the engine stopped the node at run time, on any kind but a plugin', () => {
        heardFailure(STOPPED);
        const { rerender, container } = render(<CoreNodePill nodeId="w" kind={wob({ allowed: true })} />);
        expect(screen.getByText('Stopped').getAttribute('data-written')).toBe('stopped');
        rerender(<CoreNodePill nodeId="w" kind={{ id: 'audio.lowpass', dir: null, in: [], out: [] }} />);
        expect(screen.getByText('Stopped')).toBeTruthy();
        rerender(<CoreNodePill nodeId="w" kind={{ id: 'clap.verb', dir: null, in: [], out: [], plugin: { format: 'clap', id: 'verb', name: 'Verb', vendor: 'x', instrument: false, installed: true } }} />);
        expect(container.textContent).toBe('');
    });

    it('draws no dot: a word in a tinted pill', () => {
        desktop();
        const { container } = render(<CoreNodePill nodeId="w" kind={wob()} />);
        expect(container.querySelector('[class*="dot"]')).toBeNull();
        expect(screen.getByRole('button').textContent).toBe('Allow');
        expect(container.querySelectorAll('button, span.oj-status-pill')).toHaveLength(1);
    });
});

describe('the source, in place of the face', () => {
    it('reads the kind from the app, shows its ports and the compiler\'s error at its line, and E opens it', async () => {
        const asked = desktop((command) => (command === 'core_read_kind' ? { ports: PORTS, source: SOURCE } : null));
        heardProblem(PROBLEM);
        render(<CoreNodePill nodeId="w" kind={wob()} />);
        act(() => {
            expect(nodeKeys('w')?.inside?.()).toBe(true);
        });
        expect(useCoreWritten.getState().source).toBe('w');
        render(<CoreWrittenSource node={node} kind={wob()} />);
        const field = await screen.findByRole('textbox', { name: 'w source' }) as HTMLTextAreaElement;
        await waitFor(() => expect(field.value).toBe(SOURCE));
        expect(asked[0]).toEqual({ command: 'core_read_kind', args: { kind: 'made.wob' } });
        expect([...document.querySelectorAll('[data-written-port]')].map((chip) => chip.getAttribute('data-written-port'))).toEqual(['in:audio', 'in:rate', 'out:audio']);
        expect(document.querySelector('[data-written-line="2"]')?.className).toBe('core-written__bad');
        expect(document.querySelector('[data-written-line="1"]')?.className).toBeFalsy();
        const said = document.querySelector('[data-written-error]')!;
        expect(said.textContent).toBe("2:24there is no 'cutof': it is not a port of kind.oj, nor bound above");
        expect(field.getAttribute('aria-invalid')).toBe('true');
        // The caret at the error's place.
        expect(field.selectionStart).toBe(SOURCE.indexOf('cutof'));
    });

    it('saves with Ctrl+Enter through the app (Cmd+Enter too), and Q leaves', async () => {
        const asked = desktop((command) => (command === 'core_read_kind' ? { ports: PORTS, source: SOURCE } : null));
        heardProblem(PROBLEM);
        showSource('w');
        render(<CoreWrittenSource node={node} kind={wob()} />);
        const field = await screen.findByRole('textbox', { name: 'w source' }) as HTMLTextAreaElement;
        await waitFor(() => expect(field.value).toBe(SOURCE));
        const fixed = SOURCE.replace('cutof', '800');
        fireEvent.change(field, { target: { value: fixed } });
        // Changed: the old error's line is no longer underlined.
        expect(document.querySelector('.core-written__bad')).toBeNull();
        fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
        await waitFor(() => expect(asked.filter((a) => a.command === 'core_write_kind')).toEqual([{ command: 'core_write_kind', args: { kind: 'made.wob', ports: PORTS, source: fixed } }]));
        // What was said of the old version goes.
        await waitFor(() => expect(useCoreWritten.getState().broken).toEqual({}));
        fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
        await waitFor(() => expect(asked.filter((a) => a.command === 'core_write_kind')).toHaveLength(2));
        // Never an allow from here.
        expect(asked.some((a) => a.command === 'core_allow_written')).toBe(false);
        act(() => {
            expect(leaveInside()).toBe(true);
        });
        expect(useCoreWritten.getState().source).toBeNull();
    });

    it('says the app\'s refusal of a save, keeps the edit, and Escape with nothing changed leaves', async () => {
        desktop((command) => {
            if (command === 'core_write_kind') throw 'kind.sig is longer than 64 KiB';
            return { ports: PORTS, source: 'audio = audio\n' };
        });
        showSource('w');
        render(<CoreWrittenSource node={node} kind={wob()} />);
        const field = await screen.findByRole('textbox', { name: 'w source' }) as HTMLTextAreaElement;
        await waitFor(() => expect(field.value).toBe('audio = audio\n'));
        fireEvent.change(field, { target: { value: 'audio = audio * 2\n' } });
        fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
        await waitFor(() => expect(document.querySelector('[data-written-error="app"]')?.textContent).toBe('kind.sig is longer than 64 KiB'));
        expect(field.value).toBe('audio = audio * 2\n');
        // Changed: Escape lets go of the keys but stays.
        fireEvent.keyDown(field, { key: 'Escape' });
        expect(useCoreWritten.getState().source).toBe('w');
        fireEvent.change(field, { target: { value: 'audio = audio\n' } });
        fireEvent.keyDown(field, { key: 'Escape' });
        expect(useCoreWritten.getState().source).toBeNull();
    });

    it('is not offered outside the desktop app', () => {
        showSource('w');
        render(<CoreWrittenSource node={node} kind={wob()} />);
        expect(useCoreWritten.getState().source).toBeNull();
    });
});
