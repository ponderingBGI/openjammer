/**
 * The live side against a real engine on the null device: muting, the store
 * the transport pill and the audio chip read, and a ctl.transport's requests
 * and the news it says to every page.
 *
 * Needs the `oj` binary: `cd core && cargo build --release -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CoreSession } from '../CoreSession';
import { attachCoreLive, toggleCoreSound, useCoreLive } from '../coreLiveStore';
import { NodeSocket } from './nodeSocket';
import { CORE, OJ, skipWithoutOj } from './ojBinary';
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

describe.skipIf(SKIP)('a real engine playing on the null device', () => {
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
        // An instrument is played by hand too, with nothing wired to it for that.
        expect((await other.note('note synth on 60')).ok).toBe(true);
        await until('the page sees it', () => useCoreLive.getState().heldByOthers.synth?.includes(60));
        expect((await other.note('note synth off 60')).ok).toBe(true);
        const refused = await other.note('note out on 60');
        expect(refused.ok).toBe(false);
        expect(refused.reasons.join(' ')).toContain('takes no notes');
    });
});

describe.skipIf(SKIP)('a real engine playing a transport, muted', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    const sessions: CoreSession[] = [];

    afterAll(() => {
        for (const session of sessions) session.close();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('knows ctl.transport and audio.click, plays and pauses the transport, and hears its news quietly', async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-transport-'));
        const patch = join(dir, 'metronome.oj');
        writeFileSync(patch, readFileSync(join(CORE, 'examples/metronome.oj'), 'utf8'));
        engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, stdio: 'ignore' });
        const doorFile = `${patch}.ws`;
        const [url, word] = await until('the door', () => {
            const text = existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        const errors = vi.spyOn(console, 'error');
        const warnings = vi.spyOn(console, 'warn');
        const open = async () => {
            const session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
            sessions.push(session);
            await session.connect();
            return session;
        };
        const page = await open();
        const other = await open();
        const snapshot = await page.load();
        if (!snapshot) throw new Error('the page could not read the patch and kinds');
        expect(snapshot.kinds.get('ctl.transport')?.out.map((p) => p.name)).toContain('click');
        expect(snapshot.kinds.get('audio.click')?.in[0]).toMatchObject({ name: 'click', from: 'ctl.transport.click' });
        expect([...snapshot.patch.nodes.values()].map((n) => n.kind)).toEqual(['ctl.transport', 'audio.click', 'audio.out']);

        // Muted, it plays from its first block.
        const asked = await page.request('transport');
        expect(asked.ok).toBe(true);
        expect(asked.lines[0]).toMatchObject({ head: 'transport' });
        expect(asked.lines[0]!.rest).toMatch(/^clock playing position=/);

        // Another page pauses it: every page is told, between its own answers.
        expect((await other.request('transport pause')).ok).toBe(true);
        await wait(150);
        const patchAnswer = await page.request('patch');
        expect(patchAnswer.lines.map((l) => l.head)).toEqual(['is', 'is', 'is', 'is']);
        const paused = await page.request('transport clock');
        expect(paused.lines.map((l) => l.rest.split(' ').slice(0, 2).join(' '))).toEqual(['clock paused']);
        expect((await other.request('transport play')).ok).toBe(true);
        await wait(150);

        expect(errors).not.toHaveBeenCalled();
        expect(warnings).not.toHaveBeenCalled();
        errors.mockRestore();
        warnings.mockRestore();
    });
});
