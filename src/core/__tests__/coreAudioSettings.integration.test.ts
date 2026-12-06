/**
 * The Audio tab's requests against a real engine on the null device: the
 * devices it lists, and moving the running patch to another latency, rate and
 * input, or being refused and playing on.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoreSession } from '../CoreSession';
import { _resetCoreAudioSettings, changeAudio, listDevices, useCoreAudioSettings } from '../coreAudioSettings';
import { attachCoreLive, useCoreLive } from '../coreLiveStore';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
// The newest build: `cargo build -p oj` writes the debug one, and an older
// release build left beside it would test an older protocol.
const OJ = ['target/debug/oj', 'target/release/oj']
    .map((path) => join(CORE, path))
    .filter((path) => existsSync(path))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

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

describe.skipIf(!OJ)('the Audio tab on a real engine playing on the null device', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    const sessions: CoreSession[] = [];
    let detach: (() => void) | null = null;

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-audio-'));
        const patch = join(dir, 'keys.oj');
        writeFileSync(patch, readFileSync(join(CORE, 'examples/keys.oj'), 'utf8'));
        engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], {
            cwd: dir,
            stdio: 'ignore',
            env: { ...process.env, OJ_TEST_DEVICES: '1' },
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

    afterAll(() => {
        detach?.();
        for (const session of sessions) session.close();
        engine?.kill();
        _resetCoreAudioSettings();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('lists the devices with the null device playing now', async () => {
        await listDevices(sessions[0]!);
        const { outputs, inputs, listed } = useCoreAudioSettings.getState();
        expect(listed).toBe(true);
        expect(outputs[0]).toMatchObject({ name: 'null', current: true, rate: 48000 });
        expect(outputs[0]!.rates).toContain(44100);
        expect(inputs[0]).toMatchObject({ name: 'null', current: false });
    });

    it('moves the patch to another latency and rate, and every page hears that it changed', async () => {
        const page = sessions[0]!;
        await until('the device', () => useCoreLive.getState().audioKnown && useCoreLive.getState().audio);
        const other = sessions[1]!;
        let told = 0;
        other.on('audioChanged', () => told++);

        expect(await changeAudio(page, 'latency', 10, null)).toBe(true);
        // Counted in whole periods, so a hair over what was asked.
        expect(useCoreLive.getState().audio?.latencyMs).toBeGreaterThanOrEqual(10);
        expect(useCoreLive.getState().audio?.latencyMs).toBeLessThan(15);
        expect(await changeAudio(page, 'rate', 44100, null)).toBe(true);
        expect(useCoreLive.getState().audio).toMatchObject({ device: 'null', rate: 44100 });
        await until('the other page is told', () => told >= 2);
        expect((await other.audio())?.rate).toBe(44100);
        expect((await page.time())?.rate).toBe(44100);
        // The patch is the one it was.
        expect((await page.load())?.patch.nodes.has('keys')).toBe(true);
    });

    it('takes an input and lets it go', async () => {
        const page = sessions[0]!;
        expect(await changeAudio(page, 'input', 'null', null)).toBe(true);
        expect(useCoreLive.getState().input).toMatchObject({ device: 'null' });
        expect(await changeAudio(page, 'input', 'off', null)).toBe(true);
        expect(useCoreLive.getState().input).toBeNull();
    });

    it('is refused a device that does not start, and plays on where it was', async () => {
        const page = sessions[0]!;
        expect(await changeAudio(page, 'device', 'null-unstartable', null)).toBe(false);
        expect(useCoreAudioSettings.getState().refused).toMatch(/plays on null again/);
        expect(await changeAudio(page, 'device', 'No Such Card "9"', null)).toBe(false);
        await until('what plays is read again', () => useCoreLive.getState().audio?.device === 'null');
        expect(await changeAudio(page, 'rate', 1000, null)).toBe(false);
        expect((await page.audio())?.rate).toBe(44100);
    });
});
