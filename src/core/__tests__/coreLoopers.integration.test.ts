/**
 * A looper's layer mutes and View, Pause loopers against a real engine:
 * `oj serve` on a patch where a sine plays into an `audio.looper` and an
 * `audio.envelope` hears only the loop, on the null device. Layers are laid
 * with the face's trigger (`fire loop.record`); a mute goes through the graph
 * store as the face's button sends it, and one undo takes it back; Pause
 * loopers goes through the menu's call. What is heard is read from the
 * envelope's level, what is held from the looper's `state`, both watched by
 * a second client, and what is kept from the patch file.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { looperSets, loopersIn, toggleLoopers } from '../coreLoopers';
import { useCoreRuntime } from '../coreRuntime';
import { writeWav } from '../coreSamples';
import { CoreSession } from '../CoreSession';
import { looperSeen } from '../looperTakes';
import { docFromLines } from '../protocol';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

const PATCH = [
    'node tone audio.sine freq=220 level=0.5',
    'node loop audio.looper length=0.25 wet=1 dry=0',
    'node env audio.envelope release=0.02',
    'node out audio.out',
    'wire tone.audio -> loop.audio',
    'wire loop.audio -> env.audio',
    'wire loop.audio -> out.audio',
    '',
].join('\n');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(20);
    }
}

describe.skipIf(SKIP)('a looper\'s mutes and Pause loopers on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let other: CoreSession;
    let binding: CoreGraphBinding;
    let door: [string, string] = ['', ''];

    const level = () => Number(other.values.get('env.level') ?? NaN);
    const state = () => other.values.get('loop.state');
    const setIn = (port: string) => docFromLines(readFileSync(patchFile, 'utf8').split('\n')).nodes.get('loop')?.sets.get(port);
    const store = () => useGraphStore.getState();

    const serve = async () => {
        rmSync(`${patchFile}.ws`, { force: true });
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore', env: engineEnv({}) });
        door = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        }, 60_000);
    };

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-looper-'));
        patchFile = join(dir, 'loop.oj');
        writeFileSync(patchFile, PATCH);
        await serve();
        const [url, word] = door;
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        useHistoryStore.getState().clear();
        await page.connect();
        await binding.idle();
        await page.watch('loop.state');
        other = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        for (const ref of ['env.level', 'loop.state', 'loop.layers', 'loop.position']) await other.watch(ref);
    }, 120_000);

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        other?.close();
        page?.close();
        binding?.detach();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('lays two layers, mutes one and then both, and one undo brings a layer back', async () => {
        expect((await page.fire('loop.record')).ok).toBe(true);
        await until('the first take plays', () => state() === '3' && other.values.get('loop.layers') === '1', 10_000);
        expect((await page.fire('loop.record')).ok).toBe(true);
        await until('a second layer', () => state() === '3' && other.values.get('loop.layers') === '2', 10_000);
        await until('the loop is heard', () => level() > 0.1, 5_000);

        // Layer 1 muted from the face: an edit kept in the patch, and layer 2 still heard.
        store().updateNodeData('loop', { mute1: 1 });
        await binding.idle();
        expect(setIn('mute1')).toBe('1');
        await wait(300);
        expect(level()).toBeGreaterThan(0.1);

        // Both muted: the loop is silent.
        store().updateNodeData('loop', { mute2: 1 });
        await binding.idle();
        await until('silence', () => level() < 0.01, 5_000);
        expect(other.values.get('loop.layers')).toBe('2');

        // One undo takes the second mute back, and that layer is heard again.
        useHistoryStore.getState().undo();
        await binding.idle();
        expect(setIn('mute2')).toBeUndefined();
        expect(setIn('mute1')).toBe('1');
        await until('layer 2 again', () => level() > 0.1, 5_000);
    }, 60_000);

    it('holds the looper where it is with Pause loopers, and lets it go on with Resume loopers', async () => {
        const entries = useHistoryStore.getState().entries.length;
        expect(await toggleLoopers(page)).toEqual([]);
        await until('held', () => state() === '6', 5_000);
        await until('the held loop is silent', () => level() < 0.01, 5_000);
        const held = other.values.get('loop.position');
        await wait(300);
        expect(other.values.get('loop.position')).toBe(held);
        // The page hears it is held (the menu watches each looper's state), so the same call resumes.
        await until('the page hears it is held', () => page.values.get('loop.state') === '6', 5_000);
        expect(await toggleLoopers(page)).toEqual([]);
        await until('playing again', () => state() === '3', 5_000);
        await until('heard again', () => level() > 0.1, 5_000);
        expect(other.values.get('loop.layers')).toBe('2');
        // A performer's gesture, not an edit: nothing went into undo.
        expect(useHistoryStore.getState().entries).toHaveLength(entries);
    }, 60_000);
    it('finds a looper inside a group, reading the group inside first, and holds and resumes it by its path', async () => {
        const inner = await binding.addKind('audio.looper', { x: 600, y: 600 });
        await binding.idle();
        store().selectNodes([inner!]);
        const group = await binding.groupSelected();
        await binding.idle();
        expect(group).toBeTruthy();
        const path = `${group}/${inner}`;
        // A session that has read no inside yet still finds it.
        const fresh = new CoreSession({ url: door[0], word: door[1], socket: (at) => new NodeSocket(at), reconnect: false });
        await fresh.connect();
        try {
            expect(fresh.insides.size).toBe(0);
            await fresh.watch(`${path}.state`);
            await fresh.watch('loop.state');
            // The inner looper has nothing recorded: record so it has a loop to hold.
            expect((await fresh.fire(`${path}.record`)).ok).toBe(true);
            await until('the inner looper records', () => fresh.values.get(`${path}.state`) === '2', 5_000);
            expect(await toggleLoopers(fresh)).toEqual([]);
            expect(loopersIn(fresh)).toEqual(['loop', path]);
            await until('both held', () => fresh.values.get(`${path}.state`) === '6' && fresh.values.get('loop.state') === '6', 5_000);
            expect(await toggleLoopers(fresh)).toEqual([]);
            await until('both going on', () => fresh.values.get(`${path}.state`) === '2' && fresh.values.get('loop.state') === '3', 5_000);
        } finally {
            fresh.close();
        }
    }, 60_000);

    it('keeps a layer of a looper inside a group, on a page opened later and over a crash of the engine', async () => {
        const group = [...page.patch.nodes].find(([, { kind }]) => kind.startsWith('group.'))![0];
        const path = loopersIn(page).find((node) => node.startsWith(`${group}/`))!;
        // The page is opened again: the group is read after the patch.
        binding.detach();
        page.close();
        page = new CoreSession({ url: door[0], word: door[1], socket: (at) => new NodeSocket(at), reconnect: false });
        const later = attachCoreGraph(page);
        binding = later;
        await page.connect();
        await later.idle();
        await other.watch(`${path}.state`);
        // The take of the test before is still going on.
        await until('the inner looper records', () => other.values.get(`${path}.state`) === '2', 5_000);
        expect((await page.fire(`${path}.record`)).ok).toBe(true);
        await until('the layer in the project', () => looperSets(page, path)?.get('layer1')?.startsWith('blob:'), 10_000);

        // The engine writes down where the loop is a moment after it begins to play: the next one goes on from there.
        await until('where the loop is, on the disk', () => existsSync(`${patchFile}.left`) && readFileSync(`${patchFile}.left`, 'utf8').includes(`${path} along `), 5_000);
        const gone = new Promise((resolve) => engine!.once('exit', resolve));
        engine!.kill('SIGKILL');
        await gone;
        await serve();
        // What the engine before had said counts no more.
        page.values.clear();
        await page.retarget({ url: door[0], word: door[1] });
        await until('the layer again', () => page.values.get(`${path}.kept`) === '1' && page.values.get(`${path}.state`) === '3', 15_000);
        await until('the group read again', () => looperSets(page, path) !== null);
        await later.idle();
        expect(looperSets(page, path)?.get('layer1')).toMatch(/^blob:/);
    }, 60_000);

    it('draws a layer that comes from a file as the file is: eight clicks, and nothing between them', async () => {
        const rate = 48_000;
        const sound = new Float32Array(4.8 * rate);
        for (let click = 0; click < 8; click++) for (let i = 0; i < 480; i++) sound[Math.round(click * 0.6 * rate) + i] = Math.sin(i * 0.3) * Math.exp(-i / 80);
        const bytes = writeWav([sound], rate);
        const hash = createHash('sha256').update(bytes).digest('hex');
        mkdirSync(`${patchFile}.blobs`, { recursive: true });
        writeFileSync(join(`${patchFile}.blobs`, hash), bytes);
        const clicks = await binding.addKind('audio.looper', { x: 900, y: 0 });
        const set = await binding.applyEdit(() => [`set ${clicks}.layer1 blob:${hash}:clicks.wav`], 'Clicks');
        expect(set.ok).toBe(true);
        expect((await page.fire(`${clicks}.play`)).ok).toBe(true);
        const shape = await until('its shape', () => looperSeen(useCoreRuntime.getState().hub, clicks!)?.memory.layers.get(1) ?? undefined, 10_000);
        expect([...shape.keys()].filter((part) => !Number.isNaN(shape[part]!))).toEqual([0, 12, 24, 36, 48, 60, 72, 84]);
    }, 60_000);
});
