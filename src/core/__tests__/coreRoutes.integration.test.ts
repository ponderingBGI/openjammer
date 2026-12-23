/**
 * An output device per `audio.out` node against a real engine on the null
 * device: a node routed to a device of its own as the engine listed it, what
 * every page then shows of it, and a device that is unplugged and comes back.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoreSession } from '../CoreSession';
import { _resetCoreAudioSettings, listDevices, routeOutput, useCoreAudioSettings } from '../coreAudioSettings';
import { attachCoreLive, useCoreLive } from '../coreLiveStore';
import { NodeSocket } from './nodeSocket';
import { OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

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

const PATCH = 'node mix audio.sine freq=250 level=0.3\nnode main audio.out\nnode beep audio.sine freq=1000 level=0.3\nnode click audio.out\nwire mix.audio -> main.audio\nwire beep.audio -> click.audio\n';

describe.skipIf(SKIP)('a node on an output of its own, on a real engine', () => {
    let dir = '';
    let plug = '';
    let engine: ChildProcess | null = null;
    const sessions: CoreSession[] = [];
    let detach: (() => void) | null = null;

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-routes-'));
        const patch = join(dir, 'cue.oj');
        plug = join(dir, 'plugged');
        writeFileSync(patch, PATCH);
        writeFileSync(plug, '');
        engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], {
            cwd: dir,
            stdio: 'ignore',
            env: { ...process.env, OJ_TEST_DEVICES: '1', OJ_ROUTES: join(dir, 'routes'), OJ_TEST_PLUG: plug },
        });
        const doorFile = `${patch}.ws`;
        const [url, word] = await until('the door', () => {
            const text = existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        for (let i = 0; i < 2; i++) {
            const session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
            sessions.push(session);
            await session.connect();
        }
        detach = attachCoreLive(sessions[0]!);
    });

    afterAll(async () => {
        detach?.();
        for (const session of sessions) session.close();
        // The engine writes beside the patch until it ends: its folder is
        // taken away once it has.
        if (engine && engine.exitCode === null && engine.signalCode === null) {
            const gone = new Promise((resolve) => engine!.once('exit', resolve));
            engine.kill();
            await gone;
        }
        _resetCoreAudioSettings();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('routes a node to an output the engine listed, and every page hears that the audio changed', async () => {
        const [page, other] = sessions as [CoreSession, CoreSession];
        // Named before the engine listed it: refused, and nothing changes.
        expect(await routeOutput(page, 'click', 'null-44100')).toMatch(/not an output the engine listed/);
        await listDevices(page);
        expect(useCoreAudioSettings.getState().outputs.map((d) => d.name)).toEqual(expect.arrayContaining(['null-44100', 'null-plug']));
        let changed = 0;
        const off = other.on('audioChanged', () => { changed += 1; });
        expect(await routeOutput(page, 'click', 'null-44100')).toBeNull();
        expect(useCoreLive.getState().routes.click).toMatchObject({ device: 'null-44100' });
        await until('the other page heard it', () => changed > 0);
        off();
        const route = await until('the click plays on its own device', () => {
            const said = useCoreLive.getState().routes.click;
            return said?.state === 'playing' ? said : undefined;
        });
        expect(route.latencyMs).toBeGreaterThan(30);
        // Not an edit: the patch says nothing of it.
        expect(page.patch.nodes.get('click')?.sets.size ?? 0).toBe(0);
        expect(await routeOutput(page, 'beep', 'null-44100')).toMatch(/not an audio\.out/);
    });

    it('shows a device that is unplugged as away, and playing again when it is back', async () => {
        const page = sessions[0]!;
        // Its own start, so that it runs alone too: the devices listed, and the click on one of its own.
        await listDevices(page);
        expect(await routeOutput(page, 'click', 'null-44100')).toBeNull();
        await until('the click plays on its own device', () => useCoreLive.getState().routes.click?.state === 'playing');
        expect(await routeOutput(page, 'main', 'null-plug')).toBeNull();
        await until('main plays on the plug', () => useCoreLive.getState().routes.main?.state === 'playing');
        rmSync(plug);
        await until('main is away', () => useCoreLive.getState().routes.main?.state === 'away');
        // The other node's device plays on.
        expect(useCoreLive.getState().routes.click?.state).toBe('playing');
        writeFileSync(plug, '');
        await until('main is back', () => useCoreLive.getState().routes.main?.state === 'playing');
        expect(await routeOutput(page, 'main', null)).toBeNull();
        expect(useCoreLive.getState().routes.main).toBeUndefined();
    });
});
