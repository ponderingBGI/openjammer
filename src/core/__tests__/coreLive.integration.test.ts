/**
 * The live side against a real engine on the null device: muting, and the
 * store the transport pill and the audio chip read.
 *
 * Needs the `oj` binary: `cd core && cargo build --release -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoreSession } from '../CoreSession';
import { attachCoreLive, toggleCoreSound, useCoreLive } from '../coreLiveStore';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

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

describe.skipIf(!OJ)('a real engine playing on the null device', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    let door: [string, string] = ['', ''];
    const sessions: CoreSession[] = [];
    let detach: (() => void) | null = null;

    const open = async () => {
        const session = new CoreSession({ url: door[0], word: door[1], socket: (at) => new NodeSocket(at), reconnect: false });
        sessions.push(session);
        await session.connect();
        return session;
    };

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-live-'));
        const patch = join(dir, 'keys.oj');
        writeFileSync(patch, readFileSync(join(CORE, 'examples/keys.oj'), 'utf8'));
        engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore' });
        const doorFile = `${patch}.ws`;
        door = await until('the door', () => {
            const text = existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
    });

    afterAll(() => {
        detach?.();
        for (const session of sessions) session.close();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('says the device, mutes and unmutes it, and tells every page', async () => {
        const page = await open();
        const other = await open();
        detach = attachCoreLive(page);
        const audio = await until('the device', () => useCoreLive.getState().audioKnown && useCoreLive.getState().audio);
        expect(audio).toMatchObject({ device: 'null', rate: 48000, latencyMs: 40, muted: true });

        const heard: boolean[] = [];
        other.on('muted', (muted) => heard.push(muted));
        toggleCoreSound(page);
        // Shown at once, before the engine answers.
        expect(useCoreLive.getState().audio?.muted).toBe(false);
        await until('the other page hears it', () => heard.length === 1);
        expect(heard).toEqual([false]);
        expect((await other.audio())?.muted).toBe(false);

        const { audio: back } = await other.mute(true);
        expect(back?.muted).toBe(true);
        await until('this page follows', () => useCoreLive.getState().audio?.muted === true);
    });

    it('plays notes into keys.in, tells the other pages, and says the time', async () => {
        const page = sessions[0]!;
        const other = sessions[1]!;
        const time = await page.time();
        expect(time?.rate).toBe(48000);
        expect(time!.made).toBeGreaterThanOrEqual(time!.heard);
        const on = await other.note('note keys on 64 0.9');
        expect(on.ok).toBe(true);
        await until('the page sees the key', () => useCoreLive.getState().heldByOthers.keys?.includes(64));
        await other.note('note keys off all');
        await until('and sees it let go', () => useCoreLive.getState().heldByOthers.keys?.length === 0);
        const refused = await other.note('note synth on 60');
        expect(refused.ok).toBe(false);
        expect(refused.reasons.join(' ')).toMatch(/keys\.in|midi\.in|not/);
    });
});
