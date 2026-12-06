/**
 * The engine goes away and is started again, for real: the page says it is
 * reconnecting, finds the engine again, is turned away (a new start makes a new
 * word), and with the new door from the `.ws` file is back: the patch shows,
 * and an edit reaches the file.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession, type CoreStatus } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { useCoreRuntime } from '../coreRuntime';
import { docFromLines } from '../protocol';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(50);
    }
}

describe.skipIf(!OJ)('a real engine started again', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession | null = null;
    let binding: CoreGraphBinding | null = null;

    afterAll(async () => {
        session?.close();
        binding?.detach();
        engine?.kill();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('reconnects, is turned away with the old word, and comes back with the new door', async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-restart-'));
        const patchFile = join(dir, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), patchFile);
        const doorFile = `${patchFile}.ws`;
        const serve = (address: string) => spawn(OJ!, ['serve', patchFile, '--ws', address], { cwd: dir, stdio: 'ignore' });
        const readDoor = () => {
            const text = existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        };

        engine = serve('127.0.0.1:0');
        const [url, word] = await until('the first door', readDoor);
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), maxBackoffMs: 250 });
        binding = attachCoreGraph(session);
        const statuses: CoreStatus[] = [];
        session.on('status', (status) => statuses.push(status));
        await session.connect();
        await binding.idle();
        expect(useGraphStore.getState().nodes.has('lfo')).toBe(true);

        // The engine goes away.
        unlinkSync(doorFile);
        const gone = new Promise((resolve) => engine!.once('exit', resolve));
        engine.kill();
        await gone;
        await until('retrying', () => (statuses.includes('retrying') ? true : undefined));
        expect(useCoreRuntime.getState().status).toBe('retrying');
        // What the page shows stays while it is away.
        expect(useGraphStore.getState().nodes.has('lfo')).toBe(true);

        // Started again on the same port: it answers, and turns the old word away.
        engine = serve(url.replace(/^ws:\/\//, ''));
        const [newUrl, newWord] = await until('the new door', readDoor);
        expect(newUrl).toBe(url);
        expect(newWord).not.toBe(word);
        await until('refused', () => (session!.status === 'refused' ? true : undefined));
        expect(useCoreRuntime.getState().status).toBe('refused');

        // With the new word, it is back: greeted, loaded, editable.
        await session.retarget({ word: newWord });
        expect(session.status).toBe('live');
        await binding.idle();
        expect([...useGraphStore.getState().nodes.keys()]).toEqual(['lfo', 'sweep', 'osc', 'lp', 'out']);
        useGraphStore.getState().updateNodeData('osc', { level: 0.25 });
        await binding.idle();
        expect(docFromLines(readFileSync(patchFile, 'utf8').split('\n')).nodes.get('osc')!.sets.get('level')).toBe('0.25');
        expect(statuses.filter((s) => s === 'live')).toHaveLength(2);
    }, 90_000);
});
