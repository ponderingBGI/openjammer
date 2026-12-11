/**
 * The Picture card's engine side against a real engine: `oj serve --ws` of a
 * patch with `picture.openai` pointed at a stand-in images service on this
 * computer (`imagesStandIn.ts`), the worker allowed in the test's own HOME.
 * What the card does is driven through the same calls it makes: the words as
 * one step, the picture once the job ran (`PictureFeed.settle`), another take,
 * a failure in a few words, a swap of generator refused and allowed, undone.
 *
 * Needs the `oj` binary (`cd core && cargo build -p oj`) and `python3`
 * (the worker's language). Without the binary this file skips, and says so.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { PictureFeed } from '../corePictureFeed';
import { failureKind, failureOf, failureReason, generatorOf, grantCommand } from '../corePictures';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines, type CoreDoc } from '../protocol';
import { startImagesStandIn, type StandIn } from './imagesStandIn';
import { NodeSocket } from './nodeSocket';
import { OJ, engineEnv, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();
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

describe.skipIf(SKIP)('pictures on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    let standIn: StandIn;
    let engineLog = '';
    const notices: CoreNotice[] = [];
    let env: NodeJS.ProcessEnv;

    const patch = (): CoreDoc => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const settle = () => binding.idle();

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        standIn = await startImagesStandIn({ delayMs: 900 });
        dir = mkdtempSync(join(tmpdir(), 'oj-pictures-'));
        const home = join(dir, 'home');
        mkdirSync(home);
        // Its own HOME: its own grants and kept results. The key is the stand-in's.
        env = engineEnv({ HOME: home, OPENAI_API_KEY: 'sk-test', OJ_GRANTS: '' });
        delete env.OJ_GRANTS;
        delete env.OJ_STORE;
        patchFile = join(dir, 'pictures.oj');
        writeFileSync(patchFile, [
            `node gen picture.openai url="${standIn.url}"`,
            'node art picture.plasma seed=3 width=320 height=180',
            'node show picture.out',
            'wire art.picture -> show.picture',
            '',
        ].join('\n'));
        const granted = spawnSync(OJ!, ['grant', 'picture.openai', patchFile], { env, input: 'y\n', encoding: 'utf8' });
        expect(granted.status, granted.stderr).toBe(0);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        engine.stdout!.on('data', (chunk) => (engineLog += String(chunk)));
        engine.stderr!.on('data', (chunk) => (engineLog += String(chunk)));
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        }, 120_000).catch((error: Error) => {
            throw new Error(`${error.message}\n${engineLog}`);
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(session);
        binding.onNotice((notice) => notices.push(notice));
        useHistoryStore.getState().clear();
        await session.connect();
        await settle();
    }, 180_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        await standIn?.close();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('knows the generator by its ports, as the engine describes it', () => {
        const kind = session.kinds.get('picture.openai');
        expect(generatorOf(kind)).toMatchObject({ job: true, again: { name: 'take' } });
        expect(kind?.allowed).toBe(true);
        expect(session.kinds.get('picture.comfyui')?.allowed).toBe(false);
    });

    it('shows a plain picture: what a plasma makes, at the side asked for', async () => {
        const feed = new PictureFeed(session, 'art.picture', 160);
        expect(await feed.refresh()).toBe('changed');
        expect(feed.get().picture).toMatchObject({ width: 160, height: 90 });
    });

    it('makes a picture from words: one step of undo, the picture once the job ran', async () => {
        const feed = new PictureFeed(session, 'gen.picture', 640);
        await feed.refresh();
        // A fresh node asked the service with no words, and was refused: nothing to show.
        expect(feed.get().picture).toBeNull();
        const before = useHistoryStore.getState().entries.length;
        const asks = standIn.seen.length;
        expect(await binding.setInput('gen', 'prompt', '"a quiet harbour"', 'Make picture', { width: '1536', height: '1024' })).toBe(true);
        expect(useHistoryStore.getState().entries).toHaveLength(before + 1);
        expect(await feed.settle()).toBe('changed');
        // The engine runs a job between two blocks, and hears before each block
        // the requests that have reached it: the three ops are sent together and
        // nearly always land in one pass, but one may come a pass late, and then
        // a job runs on the words alone first (an engine change closes this: see
        // the hand-back). Either way the last picture is the wide one.
        for (let tries = 0; tries < 5 && feed.get().picture?.width !== 384; tries++) await feed.settle();
        // The stand-in draws 768 x 512; asked for at most 640 a side, the engine halves it.
        expect(feed.get().picture).toMatchObject({ width: 384, height: 256 });
        expect(standIn.seen.length - asks).toBeGreaterThanOrEqual(1);
        expect(standIn.seen.length - asks).toBeLessThanOrEqual(3);
        const asked = standIn.seen[standIn.seen.length - 1]!;
        expect(asked).toMatchObject({ prompt: 'a quiet harbour', size: '1536x1024' });
        expect(patch().nodes.get('gen')!.sets.get('prompt')).toBe('"a quiet harbour"');
    }, 60_000);

    it('asks again with the same words by turning take, and the same request is answered from what was kept', async () => {
        const feed = new PictureFeed(session, 'gen.picture', 640);
        await feed.refresh();
        const first = feed.get().picture!.mark;
        const asks = standIn.seen.length;
        expect(await binding.setInput('gen', 'take', '2', 'Another take')).toBe(true);
        // Same words, another take: the service is asked again. The stand-in draws by the words, so the picture is the same.
        expect(['same', 'changed']).toContain(await feed.settle());
        expect(standIn.seen.length).toBe(asks + 1);
        expect(await binding.setInput('gen', 'take', '1', 'Another take')).toBe(true);
        await feed.settle();
        // Take 1 with these words was made before: kept, not asked.
        expect(standIn.seen.length).toBe(asks + 1);
        expect(feed.get().picture!.mark).toBe(first);

        // Another client's edit: its `ok` comes at once, then the job holds the
        // engine, and a picture asked for meanwhile waits. The card hears the
        // op and settles: that watched wait is what it shows as the wash when
        // the edit was not its own.
        void session.request('set gen.take 3');
        await wait(150);
        const fetching = feed.settle();
        await wait(400);
        expect(feed.get().waitingSince).not.toBeNull();
        await fetching;
        expect(feed.get().waitingSince).toBeNull();
        expect(standIn.seen.length).toBe(asks + 2);
    }, 60_000);

    it('says a failure in a few words, and the node keeps its last picture', async () => {
        const feed = new PictureFeed(session, 'gen.picture', 640);
        await feed.refresh();
        const kept = feed.get().picture!.mark;
        notices.length = 0;
        expect(await binding.setInput('gen', 'prompt', '"no credit left"', 'Make picture')).toBe(true);
        await feed.settle();
        const failed = await until('the failure', () => notices.find((n) => n.level === 'failed' && failureOf(n.text, 'gen')));
        expect(failed.node).toBe('gen');
        expect(failureKind(failureReason(failed.text))).toBe('limit');
        expect(failureReason(failed.text)).toContain('HTTP 429');
        // The engine holds the picture output of a failed job (`fail=hold`).
        expect(feed.get()).toMatchObject({ holds: 'picture' });
        expect(feed.get().picture!.mark).toBe(kept);
    }, 60_000);

    it('swaps the generator in place: refused while not allowed, then kept words and one undo', async () => {
        expect(await binding.setInput('gen', 'prompt', '"no credit left"', 'Make picture')).toBe(true);
        const refused = await binding.swapKind('gen', 'picture.comfyui', 'Change generator');
        expect(refused.ok).toBe(false);
        const why = refused.reasons.join('; ');
        expect(failureKind(why)).toBe('grant');
        expect(grantCommand(why)).toBe('oj grant picture.comfyui');
        expect(patch().nodes.get('gen')!.kind).toBe('picture.openai');

        const granted = spawnSync(OJ!, ['grant', 'picture.comfyui', patchFile], { env, input: 'y\n', encoding: 'utf8' });
        expect(granted.status, granted.stderr).toBe(0);
        const swapped = await binding.swapKind('gen', 'picture.comfyui', 'Change generator');
        expect(swapped.reasons).toEqual([]);
        await settle();
        const node = patch().nodes.get('gen')!;
        expect(node.kind).toBe('picture.comfyui');
        expect(node.sets.get('prompt')).toBe('"no credit left"');
        useHistoryStore.getState().undo();
        await settle();
        await until('the undo', () => (patch().nodes.get('gen')?.kind === 'picture.openai' ? true : undefined));
        expect(patch().nodes.get('gen')!.sets.get('url')).toBe(`"${standIn.url}"`);
    }, 60_000);
});
