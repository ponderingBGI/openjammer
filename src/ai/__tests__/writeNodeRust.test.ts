/**
 * `write_node` with `language: "rust"`: it makes sure the app has Rust first
 * (the assistant's guarded install, a no remembered by the app), waits for an
 * install within its own deadline while the message's pill follows it, then
 * writes `kind.rs` through the app's one write command, and answers as the
 * engine's verdict says. Against a stand-in app and a session whose `kinds`
 * answers the test gives.
 */

import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { resetCoreWritten } from '../../core/coreWritten';

vi.mock('../../core/coreWritten', async (original) => ({
    ...(await original<typeof import('../../core/coreWritten')>()),
    textsHash: async (ports: string, source: string) => createHash('sha256').update(`${ports}\0${source}`).digest('hex'),
}));
const textsHash = async (ports: string, source: string) => createHash('sha256').update(`${ports}\0${source}`).digest('hex');
import type { Kind } from '../../core/protocol';
import type { RustState } from '../../core/desktopEngine';
import { RUST_CANCELLED, RUST_DECLINED, RUST_INSTALL_WAIT_MS } from '../../core/coreRust';
import { useRustWait } from '../../core/rustWait';
import { useCoreRemote } from '../../core/coreRemoteStore';
import { _resetCoreToolRuns, applyCoreToolCall, WRITE_OFF_DESKTOP, WRITE_OVER_LINK, WRITTEN, WRITTEN_UNBUILT, writtenForLater } from '../coreTools';
import type { AgentToolCall } from '../types';

const LP = 'pub struct State { last: f32 }\n\npub fn process(state: &mut State, p: &Ports) {\n    let k = 0.1;\n    for (out, x) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        state.last += k * (x - state.last);\n        *out = state.last;\n    }\n}\n';
const ARGS = { name: 'lp', ports: 'in audio stream\nout audio stream fail=bypass', source: LP, language: 'rust' };
const PORTS = 'kind made.lp\nin audio stream\nout audio stream fail=bypass\n';

const lp = (more: Partial<Kind>): Kind => ({
    id: 'made.lp',
    dir: null,
    in: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    out: [{ name: 'audio', flow: 'stream', type: 'audio' }],
    written: true,
    allowed: false,
    ...more,
} as Kind);

/** A session whose `kinds` answers with the version written, building or not. */
function engine(problem?: string) {
    // The edit queue's turn comes at once: the add is built against the model, and taken.
    const applyEdit = vi.fn(async (build: (model: unknown, claimed: ReadonlySet<string>) => string[] | null) => ({ ok: true, lines: build(binding.model(), new Set()) ?? [], undo: [], reasons: [] }));
    const session = {
        on: () => () => {},
        loadKinds: async () => new Map([['made.lp', lp({ texts: await textsHash(PORTS, LP), ...(problem ? { problem } : {}) })]]),
    };
    const binding = {
        session,
        model: () => ({ patch: { nodes: new Map(), wires: new Map() }, layout: { nodes: new Map(), wires: new Map() }, kinds: new Map([['made.lp', lp({})]]) }),
        applyEdit,
    } as unknown as CoreGraphBinding;
    return { binding, applyEdit };
}

/** The desktop app: its Rust as the test sets it, its answers to an install, and every command it was asked. */
function app(start: RustState, install: 'yes' | 'no' | 'declined' | 'already' = 'yes') {
    let state = start;
    const asked: Array<{ command: string; args?: Record<string, unknown> }> = [];
    const listeners = new Set<(state: RustState) => void>();
    (window as unknown as { __TAURI__?: unknown }).__TAURI__ = {
        core: {
            invoke: async (command: string, args?: Record<string, unknown>) => {
                asked.push({ command, args });
                if (command === 'core_rust_state') return state;
                if (command === 'core_rust_install') {
                    if (install === 'yes') state = { state: 'installing', fraction: 0, confined: state.confined };
                    return install;
                }
                if (command === 'core_write_kind') return null;
                throw 'not offered here';
            },
        },
        event: {
            listen: async (event: string, handler: (e: { payload: unknown }) => void) => {
                if (event !== 'core-rust-progress') return () => {};
                const heard = (s: RustState) => handler({ payload: s });
                listeners.add(heard);
                return () => listeners.delete(heard);
            },
        },
    };
    return {
        asked,
        commands: () => asked.map((a) => a.command),
        /** The app's Rust changes, and it says so. */
        tell(next: RustState) {
            state = next;
            for (const l of listeners) l(next);
        },
        listening: () => listeners.size,
    };
}

async function pass(ms: number) {
    for (let at = 0; at < ms; at += 50) {
        await vi.advanceTimersByTimeAsync(50);
        await new Promise((resolve) => setImmediate(resolve));
    }
}

const call = (binding: CoreGraphBinding, args: Record<string, unknown> = ARGS) => applyCoreToolCall({ name: 'write_node', args } as unknown as AgentToolCall, binding);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    resetCoreWritten();
    _resetCoreToolRuns();
    useRustWait.setState({ fraction: null });
    useCoreRemote.setState({ status: 'off' });
});

afterEach(() => {
    vi.useRealTimers();
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    useCoreRemote.setState({ status: 'off' });
});

describe('write_node in Rust, with Rust installed', () => {
    it('writes kind.rs through the app\'s one write, waits for the version it wrote, and places one node', async () => {
        const fake = app({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        const { binding, applyEdit } = engine();
        const result = call(binding);
        await pass(1_000);
        expect(await result).toMatchObject({ ok: true, summary: WRITTEN });
        // No install asked, no dialog: the state, then the write, with its language.
        expect(fake.commands()).toEqual(['core_rust_state', 'core_write_kind']);
        expect(fake.asked[1]!.args).toEqual({ kind: 'made.lp', ports: PORTS, source: LP, language: 'rust' });
        expect(applyEdit).toHaveBeenCalledTimes(1);
    });

    it('answers with the compiler\'s error, and places nothing', async () => {
        app({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        const { binding, applyEdit } = engine("error[E0425]: cannot find value `k2` in this scope");
        const result = call(binding);
        await pass(1_000);
        expect(await result).toMatchObject({ ok: false, summary: 'write_node: made.lp does not build: error[E0425]: cannot find value `k2` in this scope' });
        expect(applyEdit).not.toHaveBeenCalled();
    });

    it('says it is built only once allowed where the compiler is not fenced in', async () => {
        app({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: false });
        const { binding } = engine();
        const result = call(binding);
        await pass(1_000);
        expect(await result).toMatchObject({ ok: true, summary: WRITTEN_UNBUILT });
    });

    it('never says an unfenced kind builds when its node is not placed', async () => {
        app({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: false });
        const { binding, applyEdit } = engine();
        applyEdit.mockResolvedValueOnce({ ok: false, lines: [], undo: [], reasons: ['the patch is full'] } as never);
        const result = call(binding);
        await pass(1_000);
        const said = await result;
        expect(said.ok).toBe(false);
        expect(said.summary).toMatch(/^write_node: made\.lp was written, but its node could not be placed/);
        expect(said.summary).not.toContain('builds');
    });

    it('says plainly that the kind waits for the engine to start again with the new Rust', async () => {
        // Installed while a take records: the engine running now has no compiler yet.
        app({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        const { binding, applyEdit } = engine("kind 'made.lp' cannot run here: it is not built, and there is no Rust compiler to build it (rustc was not found). Install Rust with the wasm32-unknown-unknown target (rustup target add wasm32-unknown-unknown) to build kinds on this computer.");
        const result = call(binding);
        await pass(1_000);
        expect(await result).toMatchObject({ ok: false, summary: writtenForLater('made.lp') });
        expect(applyEdit).not.toHaveBeenCalled();
    });
});

describe('write_node in Rust, without Rust', () => {
    it('asks the app once through the assistant\'s install; on a no it writes nothing and points to kind.sig', async () => {
        const fake = app({ state: 'absent', confined: true }, 'no');
        const { binding, applyEdit } = engine();
        const said = await call(binding);
        expect(said).toMatchObject({ ok: false, summary: `write_node: ${RUST_DECLINED}` });
        expect(said.summary).toContain('kind.sig');
        // The assistant's guarded install, never the one Settings uses.
        expect(fake.commands()).toEqual(['core_rust_state', 'core_rust_install']);
        expect(applyEdit).not.toHaveBeenCalled();
        expect(useRustWait.getState().fraction).toBeNull();
    });

    it('takes the app\'s remembered no as the same plain answer', async () => {
        const fake = app({ state: 'failed', sentence: 'the download was cut short', confined: false }, 'declined');
        const said = await call(engine().binding);
        expect(said.summary).toBe(`write_node: ${RUST_DECLINED}`);
        expect(fake.commands()).not.toContain('core_write_kind');
    });

    it('waits for the install it started, the pill following it, then writes', async () => {
        const fake = app({ state: 'absent', confined: true }, 'yes');
        const { binding, applyEdit } = engine();
        const result = call(binding);
        await pass(200);
        expect(useRustWait.getState().fraction).toBe(0);
        fake.tell({ state: 'installing', fraction: 0.42, confined: true });
        expect(useRustWait.getState().fraction).toBe(0.42);
        await pass(60_000);
        expect(fake.commands()).not.toContain('core_write_kind');
        fake.tell({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        await pass(1_000);
        expect(await result).toMatchObject({ ok: true, summary: WRITTEN });
        expect(useRustWait.getState().fraction).toBeNull();
        expect(fake.listening()).toBe(0);
        expect(fake.commands().filter((c) => c === 'core_write_kind')).toHaveLength(1);
        expect(fake.commands().filter((c) => c === 'core_rust_install')).toHaveLength(1);
        expect(applyEdit).toHaveBeenCalledTimes(1);
    });

    it('writes nothing when the patch was linked while it waited for the install', async () => {
        const fake = app({ state: 'absent', confined: true }, 'yes');
        const { binding, applyEdit } = engine();
        const result = call(binding);
        await pass(200);
        useCoreRemote.setState({ status: 'connected' } as never);
        fake.tell({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        await pass(1_000);
        expect(await result).toMatchObject({ ok: false, summary: WRITE_OVER_LINK });
        expect(fake.commands()).not.toContain('core_write_kind');
        expect(applyEdit).not.toHaveBeenCalled();
    });

    it('keeps the pill while another call still waits for the install', async () => {
        const fake = app({ state: 'installing', fraction: 0.3, confined: true });
        // The first call waits 2 s at most, the second the whole install.
        const { ensureRust } = await import('../../core/coreRust');
        const bridge = (await import('../../core/desktopBridge')).tauriBridge();
        const first = ensureRust(bridge, 2_000);
        const second = ensureRust(bridge);
        await pass(200);
        fake.tell({ state: 'installing', fraction: 0.5, confined: true });
        await pass(3_000);
        expect((await first).ok).toBe(false);
        expect(useRustWait.getState().fraction).toBe(0.5);
        fake.tell({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        await pass(200);
        expect(await second).toMatchObject({ ok: true });
        expect(useRustWait.getState().fraction).toBeNull();
    });

    it('waits for an install already under way without asking for another', async () => {
        const fake = app({ state: 'installing', fraction: 0.8, confined: true });
        const result = call(engine().binding);
        await pass(300);
        // An event missed: the app is asked again now and then.
        fake.tell({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        await pass(1_500);
        expect(await result).toMatchObject({ ok: true });
        expect(fake.commands()).not.toContain('core_rust_install');
    });

    it('says a failed or cancelled install plainly, and writes nothing', async () => {
        let fake = app({ state: 'absent', confined: true });
        let result = call(engine().binding);
        await pass(200);
        fake.tell({ state: 'failed', sentence: 'the installer\'s checksum does not match.', confined: true });
        expect((await result).summary).toBe('write_node: Rust is not installed: the installer\'s checksum does not match. Write it in kind.sig instead (language "sig").');
        expect(fake.commands()).not.toContain('core_write_kind');

        _resetCoreToolRuns();
        fake = app({ state: 'absent', confined: true });
        result = call(engine().binding);
        await pass(200);
        fake.tell({ state: 'absent', confined: true });
        expect((await result).summary).toBe(`write_node: ${RUST_CANCELLED}`);
        expect(useRustWait.getState().fraction).toBeNull();
    });

    it('answers by its deadline while the install never ends, and lets go of the app', async () => {
        const fake = app({ state: 'absent', confined: true });
        const started = Date.now();
        let answered = -1;
        const result = call(engine().binding).then((said) => {
            answered = Date.now() - started;
            return said;
        });
        await pass(RUST_INSTALL_WAIT_MS + 2_000);
        const said = await result;
        expect(said.ok).toBe(false);
        expect(said.summary).toMatch(/^write_node: Rust is still being installed after 10 min\./);
        expect(answered).toBeLessThanOrEqual(RUST_INSTALL_WAIT_MS + 1_100);
        expect(fake.listening()).toBe(0);
        expect(useRustWait.getState().fraction).toBeNull();
        expect(fake.commands()).not.toContain('core_write_kind');
    }, 60_000);
});

describe('write_node\'s language', () => {
    it('is kind.sig when not said, and the app is told so', async () => {
        const fake = app({ state: 'absent', confined: true });
        const sig = { name: 'lp', ports: 'in audio stream\nout audio stream', source: 'audio = onepole(audio, 500)\n' };
        const ports = 'kind made.lp\nin audio stream\nout audio stream\n';
        const session = {
            on: () => () => {},
            loadKinds: async () => new Map([['made.lp', lp({ texts: await textsHash(ports, sig.source) })]]),
        };
        const binding = { ...engine().binding, session } as unknown as CoreGraphBinding;
        const result = call(binding, sig);
        await pass(1_000);
        await result;
        // No Rust asked about for a kind.sig node.
        expect(fake.commands()[0]).toBe('core_write_kind');
        expect(fake.asked[0]!.args).toMatchObject({ language: 'sig' });
    });

    it('is "sig" or "rust" and nothing else', async () => {
        const fake = app({ state: 'installed', version: '1.95.0', bytes: 7e8, confined: true });
        const said = await call(engine().binding, { ...ARGS, language: 'faust' });
        expect(said).toMatchObject({ ok: false, summary: 'write_node: language is "sig" or "rust", not "faust".' });
        expect(fake.asked).toEqual([]);
    });

    it('is refused as before while linked, or outside the desktop app, before any install is asked', async () => {
        const fake = app({ state: 'absent', confined: true });
        useCoreRemote.setState({ status: 'connected' } as never);
        expect((await call(engine().binding)).summary).toBe(WRITE_OVER_LINK);
        useCoreRemote.setState({ status: 'off' });
        expect(fake.asked).toEqual([]);
        delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
        expect((await call(engine().binding)).summary).toBe(WRITE_OFF_DESKTOP);
    });
});
