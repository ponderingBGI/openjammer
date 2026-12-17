/**
 * The Picture card's engine side against a real engine: `oj serve --ws` of a
 * patch with `picture.openai` pointed at a stand-in images service on this
 * computer (`imagesStandIn.ts`), the worker allowed in the test's own HOME.
 * What the card does is driven through the same calls it makes: the words as
 * one step, then the press (`make gen`: every worker's job waits for one,
 * `picture.openai` too, though it says no `costs`), the picture once the job ran (the engine runs it beside the patch
 * and says `job gen done`, `coreJobs.ts`), another take, a failure in a few
 * words, a swap to a generator not allowed yet (taken, and its job says why)
 * and allowed, undone.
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
import { jobsOf, type JobEnd } from '../coreJobs';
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

    /**
     * Do an edit, and wait for the job of `gen` it asks to end as `want` says:
     * a job stopped because a later op of the same edit changed its inputs
     * again is waited past.
     */
    async function jobAfter(edit: () => Promise<unknown>, want: (end: JobEnd) => boolean = (end) => end !== 'stopped'): Promise<JobEnd> {
        const ended = new Promise<JobEnd>((resolve) => {
            const off = jobsOf(session).onEnd((node, end) => {
                if (node === 'gen' && want(end)) {
                    off();
                    resolve(end);
                }
            });
        });
        await edit();
        return Promise.race([ended, wait(30_000).then(() => { throw new Error(`no end of the job of gen\n${engineLog}`); })]);
    }

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        standIn = await startImagesStandIn({ delayMs: 900 });
        dir = mkdtempSync(join(tmpdir(), 'oj-pictures-'));
        const home = join(dir, 'home');
        mkdirSync(home);
        // Its own HOME: its own grants and kept results. The stand-in is not
        // OpenAI's address, so its key is OJ_IMAGES_KEY, for the address in
        // OJ_IMAGES_URL; the OpenAI key set beside it must never reach it.
        env = engineEnv({ HOME: home, OJ_IMAGES_KEY: 'sk-test', OJ_IMAGES_URL: standIn.url, OPENAI_API_KEY: 'sk-openai-only', OJ_GRANTS: '' });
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
        // The engine says its jobs: the first, of a node with no words, has run by now or soon.
        await until('the engine known to say its jobs', () => (jobsOf(session).live === true ? true : undefined));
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
        // A fresh node asks the service nothing until it is pressed: nothing to show.
        expect(feed.get().picture).toBeNull();
        const before = useHistoryStore.getState().entries.length;
        const asks = standIn.seen.length;
        // Saved, not made: the words alone ask nothing of the service.
        expect(await binding.setInput('gen', 'prompt', '"a quiet harbour"', 'Make picture', { width: '1536', height: '1024' })).toBe(true);
        await until('gen waits for a press', () => (jobsOf(session).waitsForPress('gen') ? true : undefined));
        expect(standIn.seen.length).toBe(asks);
        expect(await jobAfter(() => binding.press('gen'))).toBe('done');
        expect(useHistoryStore.getState().entries).toHaveLength(before + 1);
        // The job ran beside the patch; its end says the picture is there.
        expect(await feed.refresh()).toBe('changed');
        // One press, one job, for all three ops.
        // The stand-in draws 768 x 512; asked for at most 640 a side, the engine halves it.
        expect(feed.get().picture).toMatchObject({ width: 384, height: 256 });
        expect(standIn.seen.length - asks).toBe(1);
        const asked = standIn.seen[standIn.seen.length - 1]!;
        expect(asked).toMatchObject({ prompt: 'a quiet harbour', size: '1536x1024' });
        expect(patch().nodes.get('gen')!.sets.get('prompt')).toBe('"a quiet harbour"');
    }, 60_000);

    it('asks again with the same words by turning take, and the same request is answered from what was kept', async () => {
        const feed = new PictureFeed(session, 'gen.picture', 640);
        await feed.refresh();
        const first = feed.get().picture!.mark;
        const asks = standIn.seen.length;
        expect(await jobAfter(async () => {
            await binding.setInput('gen', 'take', '2', 'Another take');
            await binding.press('gen');
        })).toBe('done');
        // Same words, another take: the service is asked again. The stand-in draws by the words, so the picture is the same.
        expect(['same', 'changed']).toContain(await feed.refresh());
        expect(standIn.seen.length).toBe(asks + 1);
        const kept: string[] = [];
        const off = session.on('job', (node, news) => {
            if (node === 'gen' && news.what === 'done') kept.push(news.kept ? 'kept' : 'ran');
        });
        expect(await jobAfter(() => binding.setInput('gen', 'take', '1', 'Another take'))).toBe('done');
        off();
        // Take 1 with these words was made before: kept, not asked.
        expect(kept).toEqual(['kept']);
        expect(standIn.seen.length).toBe(asks + 1);
        await feed.refresh();
        expect(feed.get().picture!.mark).toBe(first);

        // Another client's edit and press: its `ok` comes at once, the job
        // runs beside the patch, and every client hears it start and end. A
        // picture asked for meanwhile is answered at once, with the last one.
        const ran = jobAfter(async () => {
            await session.request('set gen.take 3');
            await session.request('make gen');
        });
        await until('the job heard running', () => (jobsOf(session).get('gen')?.phase === 'running' ? true : undefined));
        const asked = performance.now();
        expect(await feed.refresh()).toBe('same');
        expect(performance.now() - asked).toBeLessThan(500);
        expect(feed.get().waitingSince).toBeNull();
        expect(await ran).toBe('done');
        expect(jobsOf(session).get('gen')).toBeNull();
        expect(standIn.seen.length).toBe(asks + 2);
    }, 60_000);

    it('makes a shape chosen as a shape, and a picture in goes to the edits endpoint', async () => {
        const asks = standIn.seen.length;
        expect(await jobAfter(async () => {
            await binding.setInput('gen', 'shape', '"tall"', 'Make picture', { width: '0', height: '0' });
            await binding.press('gen');
        })).toBe('done');
        expect(standIn.seen[standIn.seen.length - 1]).toMatchObject({ prompt: 'a quiet harbour', size: '1024x1536' });
        expect((await session.watch('gen.said')).ok).toBe(true);
        expect(await jobAfter(async () => {
            await session.request('wire art.picture -> gen.image');
            await session.request('make gen');
        })).toBe('done');
        const edit = standIn.seen[standIn.seen.length - 1]!;
        expect(edit).toMatchObject({ prompt: 'a quiet harbour', model: 'gpt-image-2', size: '1024x1536', images: 1 });
        expect(standIn.seen.length).toBeGreaterThanOrEqual(asks + 2);
        // `said` says the picture went in.
        await until('said names the picture', () => (String(session.values.get('gen.said') ?? '').includes('from image') ? true : undefined));
        await session.unwatch('gen.said');
        expect(await jobAfter(async () => {
            await session.request('unwire gen.image');
            await session.request('make gen');
        })).toBe('done');
        // The OpenAI key never went to this address.
        expect(standIn.keys.length).toBeGreaterThan(0);
        expect(standIn.keys.every((key) => key === 'Bearer sk-test')).toBe(true);
    }, 60_000);

    it('says a failure in a few words, and the node keeps its last picture', async () => {
        const feed = new PictureFeed(session, 'gen.picture', 640);
        await feed.refresh();
        const kept = feed.get().picture!.mark;
        notices.length = 0;
        expect(await jobAfter(async () => {
            await binding.setInput('gen', 'prompt', '"no credit left"', 'Make picture');
            await binding.press('gen');
        })).toBe('failed');
        const failed = await until('the failure', () => notices.find((n) => n.level === 'failed' && failureOf(n.text, 'gen')));
        expect(failed.node).toBe('gen');
        expect(failureKind(failureReason(failed.text))).toBe('limit');
        expect(failureReason(failed.text)).toContain('HTTP 429');
        // The engine holds the picture output of a failed job (`fail=hold`).
        await feed.refresh();
        expect(feed.get()).toMatchObject({ holds: 'picture' });
        expect(feed.get().picture!.mark).toBe(kept);
    }, 60_000);

    it('swaps the generator in place: a kind not allowed yet is taken and its job says why, then kept words and one undo', async () => {
        expect(await binding.setInput('gen', 'prompt', '"no credit left"', 'Make picture')).toBe(true);
        // The engine takes a node of a kind not allowed yet: the patch runs, and the node's job says how to allow it.
        notices.length = 0;
        const swapped = await binding.swapKind('gen', 'picture.comfyui', 'Change generator');
        expect(swapped.reasons).toEqual([]);
        const failed = await until('why it waits', () => notices.find((n) => n.level === 'failed' && failureOf(n.text, 'gen')));
        const why = failureReason(failed.text);
        expect(failureKind(why)).toBe('grant');
        expect(grantCommand(why)).toBe('oj grant picture.comfyui');
        await settle();
        let node = patch().nodes.get('gen')!;
        expect(node.kind).toBe('picture.comfyui');
        expect(node.sets.get('prompt')).toBe('"no credit left"');

        // Allowed while the patch runs: taken without a restart, and the job
        // waits for a press, which runs it.
        const ran = jobAfter(async () => {
            const granted = spawnSync(OJ!, ['grant', 'picture.comfyui', patchFile], { env, input: 'y\n', encoding: 'utf8' });
            expect(granted.status, granted.stderr).toBe(0);
            await until('the grant taken', () => (jobsOf(session).waitsForPress('gen') ? true : undefined));
            await session.request('make gen');
        }, () => true);
        expect(['done', 'failed']).toContain(await ran);
        node = patch().nodes.get('gen')!;
        expect(node.kind).toBe('picture.comfyui');
        useHistoryStore.getState().undo();
        await settle();
        await until('the undo', () => (patch().nodes.get('gen')?.kind === 'picture.openai' ? true : undefined));
        expect(patch().nodes.get('gen')!.sets.get('url')).toBe(`"${standIn.url}"`);
    }, 60_000);
});
