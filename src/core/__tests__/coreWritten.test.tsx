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
import { useSoundsComing } from '../web/soundsComing';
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
    attachCoreWritten,
    beginWrite,
    failureOf,
    heardAllowed,
    heardFailure,
    heardKinds,
    heardProblem,
    nodeThere,
    problemOf,
    resetCoreWritten,
    showSource,
    textsHash,
    useCoreWritten,
    wroteKind,
} from '../coreWritten';
import type { CoreSession } from '../CoreSession';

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
    resetCoreWritten();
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
        expect(useCoreWritten.getState().broken.get('made.wob')).toMatchObject({ line: 2 });
        // A node waits for a grant: this version builds.
        heardFailure(WAITS);
        expect(useCoreWritten.getState().broken.size).toBe(0);
        expect([...useCoreWritten.getState().waiting]).toEqual(['made.wob']);
        heardFailure(STOPPED);
        expect([...useCoreWritten.getState().stopped]).toEqual([['w', 'it ran for longer than the 0.005 s one run may take']]);
        heardAllowed('made.wob', () => ['w']);
        expect(useCoreWritten.getState().waiting.size + useCoreWritten.getState().stopped.size).toBe(0);
        heardFailure(BROKEN);
        const turn = beginWrite('made.wob');
        wroteKind('made.wob', turn);
        expect(useCoreWritten.getState().broken.size).toBe(0);
    });

    it('keeps a verdict the engine said before the app said the write was done, and keeps all when the write fails', () => {
        heardProblem(PROBLEM);
        // Said of the version before: it goes once the write is done.
        const first = beginWrite('made.wob');
        // Said of the version written, before the app's answer came.
        heardFailure(BROKEN);
        wroteKind('made.wob', first);
        expect(useCoreWritten.getState().broken.get('made.wob')).toMatchObject({ line: 1, column: 16 });
        // A write that is refused calls nothing: what was said stays.
        beginWrite('made.wob');
        expect(useCoreWritten.getState().broken.get('made.wob')).toMatchObject({ line: 1 });
        // A write that began after the verdict clears it.
        const third = beginWrite('made.wob');
        wroteKind('made.wob', third);
        expect(useCoreWritten.getState().broken.size).toBe(0);
    });

    it('keeps a kinds answer heard during a write only when it is of the version written', () => {
        const A = 'a'.repeat(64);
        const B = 'b'.repeat(64);
        heardKinds(new Map([['made.wob', wob({ texts: A, problem: 'kind.sig line 2, column 24: there is no \'cutof\'' })]]));
        // An answer of A, asked before, comes while B is written: A's error is not B's.
        const first = beginWrite('made.wob');
        heardKinds(new Map([['made.wob', wob({ texts: A, problem: 'kind.sig line 2, column 24: there is no \'cutof\'' })]]));
        wroteKind('made.wob', first, [], B);
        expect(useCoreWritten.getState().broken.size).toBe(0);
        // An answer of B itself, before the app said the write was done: kept.
        const second = beginWrite('made.wob');
        heardKinds(new Map([['made.wob', wob({ texts: B, problem: 'kind.sig line 1, column 3: there is no \'x\'' })]]));
        wroteKind('made.wob', second, [], B);
        expect(useCoreWritten.getState().broken.get('made.wob')).toMatchObject({ line: 1, column: 3 });
    });

    it('takes each kinds answer as the engine\'s word: its build error and its wait, whatever lines came before', () => {
        // The page came after the engine said it: the answer says it again.
        heardKinds(new Map([['made.wob', wob({ problem: 'kind.sig line 2, column 24: there is no \'cutof\'' })]]));
        expect(useCoreWritten.getState().broken.get('made.wob')).toMatchObject({ line: 2, column: 24, why: "there is no 'cutof'" });
        // Mended meanwhile: the next answer says nothing of it.
        heardKinds(new Map([['made.wob', wob()]]));
        expect(useCoreWritten.getState().broken.size).toBe(0);
        // A wait heard, then allowed while the page was away: the answer's allowed is the word.
        heardFailure(WAITS);
        heardKinds(new Map([['made.wob', wob({ allowed: true })]]));
        expect(useCoreWritten.getState().waiting.size).toBe(0);
        // A line after the answer updates it.
        heardFailure(WAITS);
        expect(useCoreWritten.getState().waiting.has('made.wob')).toBe(true);
        // A kind no longer there takes its error along.
        heardProblem(PROBLEM);
        heardKinds(new Map());
        expect(useCoreWritten.getState().broken.size).toBe(0);
    });

    it('hashes the two texts as the engine does: kind.oj, a NUL, kind.sig', async () => {
        // printf 'kind made.x\n\0a = 1\n' | sha256sum
        expect(await textsHash('kind made.x\n', 'a = 1\n')).toBe('96d51dfed2d2e8a3c509898eccba198d56fde7ae2f6c5a223a1a41d54594f71d');
    });

    it('never takes an inherited name for a node: a node called constructor or toString was not stopped', () => {
        const plain: Kind = { id: 'audio.lowpass', dir: null, in: [], out: [] };
        const { container } = render(<><CoreNodePill nodeId="constructor" kind={plain} /><CoreNodePill nodeId="toString" kind={plain} /></>);
        expect(container.textContent).toBe('');
        expect(nodeThere({ patch: { nodes: new Map() }, insides: new Map() }, 'constructor')).toBe(false);
    });
});

/** A session as `attachCoreWritten` uses one: its events said by the test. */
function fakeSession(kinds: Map<string, Kind> = new Map()) {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const session = {
        kinds,
        status: 'idle',
        word: 'w1',
        door() {
            return { url: 'ws://127.0.0.1:1', word: session.word };
        },
        patch: { nodes: new Map<string, { kind: string }>(), wires: new Map() },
        insides: new Map<string, { patch: { nodes: Map<string, { kind: string }> } }>(),
        on: (event: string, fn: (...args: unknown[]) => void) => {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(fn);
            return () => listeners.get(event)!.delete(fn);
        },
    };
    const say = (event: string, ...args: unknown[]) => act(() => listeners.get(event)?.forEach((fn) => fn(...args)));
    return { session, say, attach: () => attachCoreWritten(session as unknown as CoreSession) };
}

describe('what the page knows, kept true to the engine', () => {
    it('reads the kinds the session holds when attached: a page that loads after the error was said shows it', () => {
        const fake = fakeSession(new Map([['made.wob', wob({ problem: 'kind.sig line 2, column 24: there is no \'cutof\'' })]]));
        const detach = fake.attach();
        expect(useCoreWritten.getState().broken.get('made.wob')).toMatchObject({ line: 2 });
        // Every kinds answer after (a reload, a reconnect) is the engine's word again.
        fake.say('kindsRead', new Map([['made.wob', wob()]]));
        expect(useCoreWritten.getState().broken.size).toBe(0);
        // A patch read afresh keeps what the kinds said: the files did not change the kind.
        fake.say('problem', PROBLEM);
        fake.say('reloaded');
        expect(useCoreWritten.getState().broken.get('made.wob')).toMatchObject({ line: 2 });
        detach();
    });

    it('keeps every stop across a reconnect to the same engine, and forgets them all with another: an engine started again plays its nodes again', () => {
        const fake = fakeSession();
        fake.session.patch.nodes.set('w', { kind: 'made.wob' });
        const detach = fake.attach();
        fake.say('status', 'live');
        fake.say('failed', STOPPED);
        expect(useCoreWritten.getState().stopped.has('w')).toBe(true);
        // The socket dropped and came back to the same engine (the same word): it kept its stops.
        fake.say('status', 'retrying');
        fake.say('status', 'live');
        expect(useCoreWritten.getState().stopped.has('w')).toBe(true);
        // Another engine after a restart: a new word.
        fake.say('status', 'retrying');
        fake.session.word = 'w2';
        fake.say('status', 'live');
        expect(useCoreWritten.getState().stopped.size).toBe(0);
        // Stopped after the greeting: kept through the snapshot.
        fake.say('failed', STOPPED);
        fake.say('loaded', {});
        expect(useCoreWritten.getState().stopped.has('w')).toBe(true);
        detach();
    });

    it('keeps the stops of the engine it was attached to while live, until another greets', () => {
        const fake = fakeSession();
        fake.session.status = 'live';
        fake.session.patch.nodes.set('w', { kind: 'made.wob' });
        const detach = fake.attach();
        fake.say('failed', STOPPED);
        fake.say('status', 'retrying');
        fake.say('status', 'live');
        expect(useCoreWritten.getState().stopped.has('w')).toBe(true);
        fake.session.word = 'w2';
        fake.say('status', 'live');
        expect(useCoreWritten.getState().stopped.size).toBe(0);
        detach();
    });

    it('takes a node inside a group along when it, or its holder, goes', () => {
        const fake = fakeSession();
        const { nodes } = fake.session.patch;
        nodes.set('g', { kind: 'group.1' });
        nodes.set('h', { kind: 'group.2' });
        fake.session.insides.set('group.1', { patch: { nodes: new Map([['w', { kind: 'made.wob' }], ['x', { kind: 'audio.sine' }]]) } });
        fake.session.insides.set('group.2', { patch: { nodes: new Map([['w', { kind: 'made.wob' }]]) } });
        const detach = fake.attach();
        fake.say('failed', "node 'g/w' was silenced: its kind failed (trap)");
        fake.say('failed', "node 'h/w' was silenced: its kind failed (trap)");
        fake.say('failed', "node 'g/x' was silenced: its kind failed (trap)");
        act(() => showSource('g/w'));
        // `w` deleted inside group.1 (the session kept its copy current before saying it): g/w goes, h/w stays.
        fake.session.insides.get('group.1')!.patch.nodes.delete('w');
        fake.say('inside', 'group.1', 'del w');
        expect([...useCoreWritten.getState().stopped.keys()].sort()).toEqual(['g/x', 'h/w']);
        expect(useCoreWritten.getState().source).toBeNull();
        // Made again, healthy: no Stopped.
        fake.session.insides.get('group.1')!.patch.nodes.set('w', { kind: 'made.wob' });
        fake.say('inside', 'group.1', 'node w made.wob');
        expect(useCoreWritten.getState().stopped.has('g/w')).toBe(false);
        // An inside this page never read: w of that kind goes all the same.
        fake.session.insides.delete('group.2');
        fake.say('inside', 'group.2', 'kind w audio.sine');
        expect(useCoreWritten.getState().stopped.has('h/w')).toBe(false);
        // The holder goes: what was inside it goes too.
        nodes.delete('g');
        fake.say('op', { op: 'del', id: 'g' }, 'del g', false);
        expect(useCoreWritten.getState().stopped.size).toBe(0);
        detach();
    });

    it('looks at every place a name stands in a path: g/w/w goes when w changes inside the inner group', () => {
        const fake = fakeSession();
        fake.session.patch.nodes.set('g', { kind: 'group.outer' });
        fake.session.insides.set('group.outer', { patch: { nodes: new Map([['w', { kind: 'group.inner' }]]) } });
        fake.session.insides.set('group.inner', { patch: { nodes: new Map([['w', { kind: 'made.wob' }]]) } });
        const detach = fake.attach();
        fake.say('failed', "node 'g/w/w' was silenced: its kind failed (trap)");
        act(() => showSource('g/w/w'));
        // The inner `w` is made another kind: it is still there, so only the op can clear it.
        fake.session.insides.get('group.inner')!.patch.nodes.set('w', { kind: 'audio.sine' });
        fake.say('inside', 'group.inner', 'kind w audio.sine');
        expect(useCoreWritten.getState().stopped.size).toBe(0);
        expect(useCoreWritten.getState().source).toBeNull();
        detach();
    });

    it('lets go of a node that is not there after a snapshot', () => {
        const fake = fakeSession();
        fake.session.patch.nodes.set('w', { kind: 'made.wob' });
        const detach = fake.attach();
        fake.say('failed', STOPPED);
        act(() => showSource('w'));
        fake.session.patch.nodes.delete('w');
        fake.say('loaded', {});
        expect(useCoreWritten.getState().stopped.size).toBe(0);
        expect(useCoreWritten.getState().source).toBeNull();
        detach();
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
    it('says, in a page, that the sound of a shipped instrument is on its way or could not be fetched, and goes once it is here', () => {
        const piano: Kind = { id: 'instrument.piano', dir: null, in: [], out: [], patch: true, shipped: true };
        const hash = 'a'.repeat(64);
        useSoundsComing.setState({ coming: { [hash]: 'loading' }, ofKind: { 'instrument.piano': [hash] } });
        const { container } = render(<CoreNodePill nodeId="p" kind={piano} />);
        const pill = () => container.querySelector('[data-sound]')!;
        expect(pill().firstChild!.textContent).toBe('Loading');
        act(() => useSoundsComing.setState({ coming: { [hash]: 'failed' } }));
        expect(pill().firstChild!.textContent).toBe('Not loaded');
        act(() => useSoundsComing.setState({ coming: {} }));
        expect(container.textContent).toBe('');
    });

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
        const asked = desktop((command) => (command === 'core_read_kind' ? { ports: PORTS, source: SOURCE, language: 'sig' } : null));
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
        await waitFor(() => expect(asked.filter((a) => a.command === 'core_write_kind')).toEqual([{ command: 'core_write_kind', args: { kind: 'made.wob', ports: PORTS, source: fixed, language: 'sig' } }]));
        // What was said of the old version goes.
        await waitFor(() => expect(useCoreWritten.getState().broken.size).toBe(0));
        fireEvent.keyDown(field, { key: 'Enter', metaKey: true });
        await waitFor(() => expect(asked.filter((a) => a.command === 'core_write_kind')).toHaveLength(2));
        // Never an allow from here.
        expect(asked.some((a) => a.command === 'core_allow_written')).toBe(false);
        act(() => {
            expect(leaveInside()).toBe(true);
        });
        expect(useCoreWritten.getState().source).toBeNull();
    });


    it('saves a kind written in Rust as Rust: the language the app read is the one written', async () => {
        const rust = 'pub struct State;\npub fn process(_: &mut State, p: &Ports) {}\n';
        const asked = desktop((command) => (command === 'core_read_kind' ? { ports: PORTS, source: rust, language: 'rust' } : null));
        showSource('w');
        render(<CoreWrittenSource node={node} kind={wob()} />);
        const field = await screen.findByRole('textbox', { name: 'w source' }) as HTMLTextAreaElement;
        await waitFor(() => expect(field.value).toBe(rust));
        const changed = rust.replace('{}', '{ let _ = p.frames; }');
        fireEvent.change(field, { target: { value: changed } });
        fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
        await waitFor(() => expect(asked.filter((a) => a.command === 'core_write_kind')).toEqual([{ command: 'core_write_kind', args: { kind: 'made.wob', ports: PORTS, source: changed, language: 'rust' } }]));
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

    it('scrolls a long source under the wheel, and the canvas does not pan', async () => {
        desktop((command) => (command === 'core_read_kind' ? { ports: PORTS, source: Array.from({ length: 30 }, (_, i) => `let a${i} = ${i}`).join('\n') } : null));
        showSource('w');
        const canvas = vi.fn();
        const { container } = render(<div><CoreWrittenSource node={node} kind={wob()} /></div>);
        container.firstElementChild!.addEventListener('wheel', canvas);
        const field = await screen.findByRole('textbox', { name: 'w source' });
        await waitFor(() => expect((field as HTMLTextAreaElement).value).toContain('a29'));
        const wheel = new WheelEvent('wheel', { deltaY: 120, bubbles: true, cancelable: true });
        field.dispatchEvent(wheel);
        // The field's own scrolling is left to it; the canvas never hears the wheel.
        expect(wheel.defaultPrevented).toBe(false);
        expect(canvas).not.toHaveBeenCalled();
    });

    it('is not offered outside the desktop app', () => {
        showSource('w');
        render(<CoreWrittenSource node={node} kind={wob()} />);
        expect(useCoreWritten.getState().source).toBeNull();
    });
});
