/**
 * The desktop app hands the page its engine's door: the page connects on the
 * first one, retargets to each new one after a restart, reloads for another
 * patch, and shows what the engine process is doing, with a way to start it
 * again once the app gave up.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const toasts = vi.hoisted(() => ({ error: vi.fn(), warning: vi.fn() }));
vi.mock('sonner', () => ({ toast: toasts }));

import { CoreStatusHost } from '../../components/CoreStatus/CoreStatusHost';
import type { CoreGraphBinding } from '../coreGraph';
import { useCoreRuntime } from '../coreRuntime';
import { desktopEngineView, patchName, statusView } from '../coreStatusView';
import { isDesktopCore, type CoreTarget } from '../coreSwitch';
import { askDesktopProject, tauriBridge, type DesktopBridge } from '../desktopBridge';
import {
    allowWorkersThroughApp,
    allowWrittenFromApp,
    cancelRustInstall,
    followDesktopEngine,
    followRust,
    installRustFromApp,
    installRustFromSettings,
    NO_ENGINE_STARTED,
    removeRustFromApp,
    RUST_OVER_LINK,
    rustStateFromApp,
    writeKindFromApp,
    type DesktopEngineStatus,
    type RustState,
    type StampedEngineStatus,
} from '../desktopEngine';
import { useCoreRemote } from '../coreRemoteStore';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { allowWorkerFromApp, setAllowWorker } from '../corePictures';

afterEach(() => {
    cleanup();
    useCoreRuntime.setState({ binding: null, status: 'idle', detail: undefined, engine: undefined });
    delete (window as unknown as { __TAURI__?: unknown }).__TAURI__;
    vi.clearAllMocks();
});

const PATCH = '/home/me/Documents/OpenJammer/Untitled/Untitled.oj';
const door = (port: number, word: string): CoreTarget => ({ url: `ws://127.0.0.1:${port}`, word });
const running = (target: CoreTarget, pid = 1, patch = PATCH): DesktopEngineStatus => ({ state: 'running', patch, door: target, pid, restarts: 0 });

/** An app whose status and events the test drives. */
function fakeApp(first: StampedEngineStatus | Error | (() => Promise<StampedEngineStatus>)) {
    let handler: ((status: StampedEngineStatus) => void) | null = null;
    const invoke = vi.fn(async (command: string) => {
        if (command !== 'core_engine_status') return null;
        if (first instanceof Error) throw first;
        if (typeof first === 'function') return first();
        return first;
    });
    const unlisten = vi.fn();
    const bridge: DesktopBridge = {
        invoke: invoke as DesktopBridge['invoke'],
        listen: (async (event: string, h: (status: StampedEngineStatus) => void) => {
            expect(event).toBe('core-engine');
            handler = h;
            return unlisten;
        }) as DesktopBridge['listen'],
    };
    return { bridge, invoke, unlisten, say: (status: StampedEngineStatus) => handler?.(status) };
}

/** A page whose first conversation never finishes unless the test says so. */
function fakeOpen() {
    const retarget = vi.fn(() => new Promise<void>(() => {}));
    const binding = { session: { retarget } } as unknown as CoreGraphBinding;
    const open = vi.fn((_target: CoreTarget) => binding);
    return { open, retarget, binding };
}

describe('following the app’s engine', () => {
    it('waits while the engine starts, then connects to its door', async () => {
        const app = fakeApp({ state: 'starting', patch: PATCH, attempt: 1 });
        const page = fakeOpen();
        await followDesktopEngine(app.bridge, { open: page.open });
        expect(page.open).not.toHaveBeenCalled();
        expect(useCoreRuntime.getState().engine).toEqual({ state: 'starting', patch: PATCH, attempt: 1 });
        app.say(running(door(41000, 'first')));
        expect(page.open).toHaveBeenCalledWith(door(41000, 'first'));
    });

    it('takes each new door after a restart, without anyone pasting it', async () => {
        const app = fakeApp(running(door(41000, 'first')));
        const page = fakeOpen();
        const follow = await followDesktopEngine(app.bridge, { open: page.open });
        expect(follow.binding()).toBe(page.binding);
        app.say({ state: 'restarting', patch: PATCH, attempt: 1, maxAttempts: 5, inMs: 500, reason: 'the engine stopped (ended by signal 9)' });
        expect(page.retarget).not.toHaveBeenCalled();
        app.say(running(door(42000, 'second'), 2));
        expect(page.retarget).toHaveBeenCalledWith(door(42000, 'second'));
        // The same door again is not a reason to reconnect.
        app.say(running(door(42000, 'second'), 2));
        expect(page.retarget).toHaveBeenCalledTimes(1);
        expect(page.open).toHaveBeenCalledTimes(1);
    });

    it('takes a door that came while the first conversation never finished', async () => {
        // The engine greeted, then died before its first snapshot: that
        // conversation never settles, and the new door must still be taken.
        const app = fakeApp(running(door(41000, 'first')));
        const page = fakeOpen();
        await followDesktopEngine(app.bridge, { open: page.open });
        app.say({ state: 'restarting', patch: PATCH, attempt: 1, maxAttempts: 5, inMs: 500, reason: 'the engine stopped' });
        app.say(running(door(43000, 'later'), 3));
        expect(page.retarget).toHaveBeenCalledWith(door(43000, 'later'));
        expect(page.open).toHaveBeenCalledTimes(1);
    });

    it('does not let a late answer or event replace a newer status', async () => {
        // The answer to asking was made before the restart but arrives after
        // the event that names the new door.
        let answer: (status: StampedEngineStatus) => void = () => {};
        const app = fakeApp(() => new Promise((r) => { answer = r; }));
        const page = fakeOpen();
        const following = followDesktopEngine(app.bridge, { open: page.open });
        await Promise.resolve();
        app.say({ ...running(door(42000, 'second'), 2), seq: 4 });
        answer({ ...running(door(41000, 'first')), seq: 2 });
        await following;
        expect(page.open).toHaveBeenCalledWith(door(42000, 'second'));
        app.say({ ...running(door(41000, 'first')), seq: 3 });
        expect(page.open).toHaveBeenCalledTimes(1);
        expect(page.retarget).not.toHaveBeenCalled();
        expect(useCoreRuntime.getState().engine).toEqual(running(door(42000, 'second'), 2));
        app.say({ state: 'restarting', patch: PATCH, attempt: 1, maxAttempts: 5, inMs: 500, reason: 'r', seq: 5 });
        expect(useCoreRuntime.getState().engine).toMatchObject({ state: 'restarting' });
    });

    it('loads afresh when the app serves another patch', async () => {
        const app = fakeApp(running(door(41000, 'first')));
        const page = fakeOpen();
        const reload = vi.fn();
        await followDesktopEngine(app.bridge, { open: page.open, reload });
        app.say({ state: 'starting', patch: '/music/set/set.oj', attempt: 1 });
        expect(reload).toHaveBeenCalledTimes(1);
        // Nothing more is done on this page.
        app.say(running(door(44000, 'other'), 4, '/music/set/set.oj'));
        expect(page.retarget).not.toHaveBeenCalled();
    });

    it('says so when the app cannot say where its engine is', async () => {
        const app = fakeApp(new Error('the IPC channel closed'));
        const page = fakeOpen();
        await followDesktopEngine(app.bridge, { open: page.open });
        expect(useCoreRuntime.getState()).toMatchObject({ status: 'closed', detail: expect.stringContaining('the IPC channel closed') });
    });

    it('says how to start it again when the app was started without its engine (OPENJAMMER_CORE=0, --no-core)', async () => {
        // What the app answers when it built no engine for its page: the command's state is not managed.
        const app = fakeApp(new Error('state not managed for field `state` on command `core_engine_status`. You must call `.manage()` before using this command'));
        const page = fakeOpen();
        await followDesktopEngine(app.bridge, { open: page.open });
        expect(useCoreRuntime.getState()).toMatchObject({ status: 'closed', detail: NO_ENGINE_STARTED });
        expect(page.open).not.toHaveBeenCalled();
    });

    it('stops listening when asked', async () => {
        const app = fakeApp({ state: 'starting', patch: PATCH, attempt: 1 });
        const page = fakeOpen();
        const follow = await followDesktopEngine(app.bridge, { open: page.open });
        follow.stop();
        expect(app.unlisten).toHaveBeenCalled();
        app.say(running(door(41000, 'first')));
        expect(page.open).not.toHaveBeenCalled();
    });
});

describe('the desktop switch and bridge', () => {
    it('is ?core=1&desktop=1 in a browser, and nothing else', () => {
        expect(isDesktopCore({ search: '?core=1&desktop=1' })).toBe(true);
        expect(isDesktopCore({ search: '?desktop=1' })).toBe(false);
        expect(isDesktopCore({ search: '?core=1&engine=127.0.0.1:1' })).toBe(false);
    });

    it('finds the app’s invoke and listen, and asks it for a project by choice only', async () => {
        expect(tauriBridge()).toBeNull();
        await expect(askDesktopProject('open')).rejects.toThrow(/desktop app only/);
        const invoke = vi.fn(async () => '/music/set/set.oj');
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: vi.fn(async () => () => {}) } };
        expect(await askDesktopProject('open')).toBe('/music/set/set.oj');
        expect(invoke).toHaveBeenCalledWith('core_project', { choice: 'open' });
    });

    it('lets the cards allow a generator through the app, naming only the kind and the patch', async () => {
        expect(allowWorkerFromApp()).toBeNull();
        // What the app answers: `allow::Said` as JSON, `"yes"`, `"already"` or `"no"`.
        const invoke = vi.fn(async (_command: string, _args?: Record<string, unknown>) => 'yes' as unknown);
        allowWorkersThroughApp({ invoke: invoke as DesktopBridge['invoke'], listen: vi.fn() });
        try {
            expect(await allowWorkerFromApp()!('picture.codex', '/music/set/set.oj')).toBe('yes');
            expect(invoke).toHaveBeenCalledWith('core_allow_worker', { kind: 'picture.codex', patch: '/music/set/set.oj' });
        } finally {
            setAllowWorker(null);
        }
    });

    it('writes and allows a written kind only through the app, naming the kind and the texts, never a path', async () => {
        // Outside the desktop app there is no way to either.
        expect(allowWrittenFromApp()).toBeNull();
        expect(writeKindFromApp()).toBeNull();
        expect(allowWrittenFromApp(null)).toBeNull();
        expect(writeKindFromApp(null)).toBeNull();
        const invoke = vi.fn(async (command: string, _args?: Record<string, unknown>) => (command === 'core_allow_written' ? 'no' : null) as unknown);
        const bridge = { invoke: invoke as DesktopBridge['invoke'], listen: vi.fn() };
        const ports = 'kind made.tone\nout audio stream\n';
        const source = 'audio = sine(440) * 0.5\n';
        await expect(writeKindFromApp(bridge)!('made.tone', ports, source)).resolves.toBeNull();
        expect(invoke).toHaveBeenLastCalledWith('core_write_kind', { kind: 'made.tone', ports, source, language: 'sig' });
        expect(await allowWrittenFromApp(bridge)!('made.tone')).toBe('no');
        expect(invoke).toHaveBeenLastCalledWith('core_allow_written', { kind: 'made.tone' });
        // The app's refusal reaches the page as its sentence.
        invoke.mockRejectedValueOnce('kinds/made.x is another sort of kind (it has no kind.sig): only a kind written in kind.sig is written over');
        await expect(writeKindFromApp(bridge)!('made.x', ports, source)).rejects.toMatch(/another sort of kind/);
        // Found from the app's own bridge in the desktop app.
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: vi.fn(async () => () => {}) } };
        expect(await allowWrittenFromApp()!('made.tone')).toBe('no');
        for (const [, args] of invoke.mock.calls) {
            expect(JSON.stringify(args ?? {})).not.toMatch(/patch|path|dir|\//);
        }
    });
});

describe('what the screen says about the app’s engine', () => {
    it('names the patch, the attempt and the reason', () => {
        expect(patchName(PATCH)).toBe('Untitled.oj');
        expect(patchName('C:\\music\\set\\set.oj')).toBe('set.oj');
        expect(desktopEngineView(running(door(1, 'w')))).toBeNull();
        expect(desktopEngineView({ state: 'starting', patch: PATCH, attempt: 1 })).toMatchObject({ tone: 'info', title: 'Starting the engine', message: expect.stringContaining('Untitled.oj') });
        expect(desktopEngineView({ state: 'restarting', patch: PATCH, attempt: 2, maxAttempts: 5, inMs: 1000, reason: 'the engine stopped (exit code 101)' }))
            .toMatchObject({ tone: 'warning', message: expect.stringMatching(/^The engine stopped \(exit code 101\)\. Starting it again in 1 s \(attempt 2 of 5\)/), offerRestart: false });
        expect(desktopEngineView({ state: 'gave-up', patch: PATCH, attempts: 5, reason: 'no.such.kind is not a kind' }))
            .toMatchObject({ tone: 'danger', offerRestart: true, message: 'No.such.kind is not a kind. It was started again 5 times and did not stay up.' });
        expect(desktopEngineView({ state: 'gave-up', patch: '', attempts: 0, reason: 'the core engine (oj) was not found' })?.message).toBe('The core engine (oj) was not found');
    });

    it('never asks for a door to paste in the desktop app', () => {
        expect(statusView('refused', undefined, true)).toMatchObject({ askForDoor: false, title: 'Reconnecting to the engine' });
        expect(statusView('retrying', 'the engine went away', true)?.message).not.toMatch(/paste/);
        expect(statusView('refused')?.askForDoor).toBe(true);
    });

    it('offers to start the engine again once the app gave up, and does it', async () => {
        const invoke = vi.fn(async () => undefined);
        (window as unknown as { __TAURI__: unknown }).__TAURI__ = { core: { invoke }, event: { listen: vi.fn() } };
        useCoreRuntime.setState({ status: 'retrying', engine: { state: 'gave-up', patch: PATCH, attempts: 5, reason: 'the engine stopped (exit code 1)' } });
        render(<CoreStatusHost />);
        expect(screen.getByText('The engine is not running')).toBeTruthy();
        expect(screen.queryByLabelText('New engine door')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Start the engine again' }));
        expect(invoke).toHaveBeenCalledWith('core_engine_restart', undefined);
    });

    it('says plainly when the app has no engine, and offers no start that cannot work', () => {
        const reason = 'the core engine (oj) was not found; looked at /opt/OpenJammer/openjammer-oj';
        const view = desktopEngineView({ state: 'missing', patch: '', reason });
        expect(view).toMatchObject({ tone: 'danger', title: 'The engine is missing', message: 'Reinstall OpenJammer to bring it back.', offerRestart: false, offerSafeMode: false });
        expect(view?.hint).toContain('The core engine (oj) was not found');
        // There is no other engine to go back to.
        expect(view?.hint).not.toContain('OPENJAMMER_CORE');
        // Before the page ever connects: never a blank app.
        useCoreRuntime.setState({ status: 'idle', engine: { state: 'missing', patch: '', reason } });
        render(<CoreStatusHost />);
        expect(screen.getByText('The engine is missing')).toBeTruthy();
        expect(screen.getByText('Reinstall OpenJammer to bring it back.')).toBeTruthy();
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('shows the connection’s own banner while the engine serves, without the paste form', () => {
        useCoreRuntime.setState({ status: 'refused', engine: running(door(1, 'w')) });
        render(<CoreStatusHost />);
        expect(screen.getByText('Reconnecting to the engine')).toBeTruthy();
        expect(screen.queryByLabelText('New engine door')).toBeNull();
    });

    it('installs, follows, cancels and removes Rust only through the app, naming nothing', async () => {
        expect(installRustFromApp(null)).toBeNull();
        expect(rustStateFromApp(null)).toBeNull();
        expect(followRust(() => {}, null)).toBeNull();
        await expect(installRustFromSettings(null)).rejects.toThrow(/desktop app/);
        await expect(removeRustFromApp(null)).rejects.toThrow(/desktop app/);
        await expect(cancelRustInstall(null)).rejects.toThrow(/desktop app/);
        const answers: Record<string, unknown> = {
            core_rust_state: { state: 'absent', confined: false },
            core_rust_install: 'declined',
            core_rust_install_from_settings: 'yes',
            core_rust_remove: 'no',
            core_rust_cancel: 'too-late',
        };
        const invoke = vi.fn(async (command: string, _args?: Record<string, unknown>) => answers[command]);
        let heard: ((state: RustState) => void) | null = null;
        const listen = vi.fn(async (_event: string, h: (state: RustState) => void) => {
            heard = h;
            return () => {};
        });
        const bridge = { invoke: invoke as DesktopBridge['invoke'], listen: listen as unknown as DesktopBridge['listen'] };
        expect(await rustStateFromApp(bridge)).toEqual({ state: 'absent', confined: false });
        const seen: RustState[] = [];
        await followRust((state) => seen.push(state), bridge);
        expect(listen).toHaveBeenCalledWith('core-rust-progress', expect.any(Function));
        heard!({ state: 'installing', fraction: 0.25, confined: true });
        expect(seen).toEqual([{ state: 'installing', fraction: 0.25, confined: true }]);
        expect(await installRustFromApp(bridge, () => false)!()).toBe('declined');
        expect(invoke).toHaveBeenLastCalledWith('core_rust_install');
        expect(await installRustFromSettings(bridge)).toBe('yes');
        expect(invoke).toHaveBeenLastCalledWith('core_rust_install_from_settings');
        expect(await cancelRustInstall(bridge)).toBe('too-late');
        expect(invoke).toHaveBeenLastCalledWith('core_rust_cancel');
        expect(await removeRustFromApp(bridge)).toBe('no');
        expect(invoke).toHaveBeenLastCalledWith('core_rust_remove');
        for (const [, args] of invoke.mock.calls) expect(args).toBeUndefined();
        // While the patch is linked with another person's, the assistant's install asks nothing of the app.
        invoke.mockClear();
        await expect(installRustFromApp(bridge, () => true)!()).rejects.toThrow(RUST_OVER_LINK);
        useCoreRemote.setState({ status: 'linked' } as Partial<ReturnType<typeof useCoreRemote.getState>>);
        try {
            await expect(installRustFromApp(bridge)!()).rejects.toThrow(RUST_OVER_LINK);
        } finally {
            useCoreRemote.setState({ status: 'off' } as Partial<ReturnType<typeof useCoreRemote.getState>>);
        }
        expect(invoke).not.toHaveBeenCalled();
        expect(await installRustFromApp(bridge)!()).toBe('declined');
    });

    it('gives the assistant no way to the Settings install or to removing Rust', () => {
        const ai = join(__dirname, '..', '..', 'ai');
        const files: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const path = join(dir, name);
                if (statSync(path).isDirectory()) walk(path);
                else if (/\.tsx?$/.test(name)) files.push(path);
            }
        };
        walk(ai);
        expect(files.length).toBeGreaterThan(5);
        for (const file of files) {
            expect(readFileSync(file, 'utf8'), file).not.toMatch(/core_rust_install_from_settings|installRustFromSettings|core_rust_remove|removeRustFromApp/);
        }
    });
});
