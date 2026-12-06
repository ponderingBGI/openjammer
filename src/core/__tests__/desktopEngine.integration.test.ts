/**
 * The desktop app's engine crashes and the app starts it again, for real: the
 * page follows the app's `core-engine` news to the new door (a new word, here a
 * new port too) and is back on the patch with nobody pasting anything. The app
 * is played by this test: it starts `oj serve` and says what the supervisor
 * would say (`src-tauri/src/core_engine/supervisor.rs`).
 *
 * Needs the `oj` binary: `(cd core && cargo build -p oj)`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { useCoreRuntime } from '../coreRuntime';
import { _resetCoreModeForTests, type CoreTarget } from '../coreSwitch';
import type { DesktopBridge } from '../desktopBridge';
import { followDesktopEngine, type DesktopEngineStatus, type DesktopFollow } from '../desktopEngine';
import { docFromLines } from '../protocol';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(50);
    }
}

describe.skipIf(!OJ)('the desktop app restarts its engine', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    let follow: DesktopFollow | null = null;
    const sessions: CoreSession[] = [];
    let binding: CoreGraphBinding | null = null;

    afterAll(() => {
        follow?.stop();
        for (const session of sessions) session.close();
        binding?.detach();
        engine?.kill();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('follows the new door the app hands over, and is back on the patch', async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-desktop-'));
        const patch = join(dir, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), patch);

        // The app: serve, wait for "serving", read the door file, as the supervisor does.
        let say: (status: DesktopEngineStatus) => void = () => {};
        let now: DesktopEngineStatus = { state: 'starting', patch, attempt: 1 };
        const serve = async (): Promise<CoreTarget> => {
            const child = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'] });
            engine = child;
            let out = '';
            child.stdout!.on('data', (chunk: Buffer) => { out += chunk.toString(); });
            await until('serving', () => (out.includes('serving ') ? true : undefined));
            const [url, word] = readFileSync(`${patch}.ws`, 'utf8').trim().split(/\s+/) as [string, string];
            return { url, word };
        };
        const bridge: DesktopBridge = {
            invoke: (async () => now) as DesktopBridge['invoke'],
            listen: (async (_event: string, handler: (status: DesktopEngineStatus) => void) => {
                say = handler;
                return () => {};
            }) as DesktopBridge['listen'],
        };
        const open = (target: CoreTarget) => {
            const session = new CoreSession({ ...target, socket: (at) => new NodeSocket(at), maxBackoffMs: 250 });
            sessions.push(session);
            binding = attachCoreGraph(session);
            void session.connect().catch(() => {});
            return binding;
        };
        // `live` is said at the greeting, before the snapshot: wait for the snapshot.
        const loaded = () => new Promise<void>((resolve) => {
            const off = sessions[0]!.on('loaded', () => { off(); resolve(); });
        });

        follow = await followDesktopEngine(bridge, { open, reload: () => { throw new Error('same patch: no reload'); } });
        const first = await serve();
        now = { state: 'running', patch, door: first, pid: engine!.pid!, restarts: 0 };
        say(now);
        await loaded();
        await binding!.idle();
        expect(useGraphStore.getState().nodes.has('lfo')).toBe(true);

        // The engine crashes; the app says so, then starts it again.
        const gone = new Promise((resolve) => engine!.once('exit', resolve));
        engine!.kill('SIGKILL');
        await gone;
        say({ state: 'restarting', patch, attempt: 1, maxAttempts: 5, inMs: 500, reason: 'the engine stopped (ended by signal 9)' });
        expect(useCoreRuntime.getState().engine?.state).toBe('restarting');
        await until('the page notices', () => (sessions[0]!.status === 'retrying' ? true : undefined));
        const second = await serve();
        expect(second.word).not.toBe(first.word);
        const back = loaded();
        say({ state: 'running', patch, door: second, pid: engine!.pid!, restarts: 1 });

        // Back, on the same session and binding, with nobody pasting a door.
        await back;
        expect(sessions[0]!.status).toBe('live');
        expect(sessions[0]!.url).toBe(second.url);
        expect(sessions).toHaveLength(1);
        await binding!.idle();
        expect([...useGraphStore.getState().nodes.keys()]).toEqual(['lfo', 'sweep', 'osc', 'lp', 'out']);
        useGraphStore.getState().updateNodeData('osc', { level: 0.25 });
        await binding!.idle();
        expect(docFromLines(readFileSync(patch, 'utf8').split('\n')).nodes.get('osc')!.sets.get('level')).toBe('0.25');
    }, 120_000);
});
