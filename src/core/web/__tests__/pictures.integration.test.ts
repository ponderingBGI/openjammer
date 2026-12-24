/**
 * The pictures of a page, on its two real engines (`public/core-web`, as
 * `bun run build:core-web` stages them): one runs the sound, the other makes
 * the pictures behind a port, as its worker does. Skips (and says so) when
 * nothing is staged; `OJ_REQUIRED=1` makes that an error.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CoreSession } from '../../CoreSession';
import { PROBE_SIDE, PictureFeed, type ShownPicture } from '../../corePictureFeed';
import { THUMB_SIDE, parsePixels, type CorePicture } from '../../corePictures';
import { skipWithoutOj } from '../../__tests__/ojBinary';
import { PictureEngine, type PageAsks, type PageHears } from '../pictureEngine';
import { PictureLink } from '../pictureLink';
import { PortSocket } from '../portSocket';
import { loadBundle, type Fetcher } from '../webAssets';
import { bootProject } from '../webBoot';
import { WebHub, lackingOf, servePort } from '../webDoor';
import { BLOCK, GuardedEngine, WebEngine, modulesFor, type Photo } from '../webEngine';
import type { CameraDoor } from '../webCameras';
import { fakeCameras } from './fakeCameras';
import { WebPictures } from '../webPictures';

const STAGED = join(process.cwd(), 'public', 'core-web');
const skip = skipWithoutOj(existsSync(join(STAGED, 'index.json')), 'the engine for a page: stage it with `bun run build:core-web`');
const files: Fetcher = {
    async get(url) {
        const bytes = readFileSync(join(STAGED, url));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
    async sha256(bytes) {
        return createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
    },
};
const RATE = 48000;

/** What the browser reads of a file: a red pixel and a blue one, or nothing when it says `no`. */
async function photo(file: Uint8Array): Promise<Photo> {
    if (new TextDecoder().decode(file).startsWith('no')) return { why: 'this browser does not read this file as a picture' };
    return { width: 2, height: 1, rgba: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]), said: '2x1' };
}

/** A frame of a camera, which here is only a colour, a pixel by one. */
const seen = (frame: ImageBitmap) => ({ width: 1, height: 1, rgba: new Uint8Array([(frame as unknown as { red: number }).red, 0, 0, 255]) });

/** The worker, in this thread: what it is told and says takes a turn of the event loop. */
class NearWorker {
    onmessage: ((event: { data: PageHears }) => void) | null = null;
    onerror: ((event: { message: string; preventDefault(): void }) => void) | null = null;
    private pictures: PictureEngine | null = null;
    private port: MessagePort | null = null;

    postMessage(said: PageAsks | { type: 'pictures'; engine: ArrayBuffer; kinds: ConstructorParameters<typeof PictureEngine>[1]; port: MessagePort }): void {
        if (said.type !== 'pictures') {
            setTimeout(() => this.pictures?.ask(said));
            return;
        }
        const { port } = said;
        this.port = port;
        this.pictures = new PictureEngine(said.engine, said.kinds, {
            sound: (message) => port.postMessage(message),
            page: (message) => setTimeout(() => this.onmessage?.({ data: message })),
            photo,
            camera: seen,
        });
        port.onmessage = (event) => this.pictures?.hear(event.data);
    }

    terminate(): void {
        this.pictures = null;
        this.port?.close();
    }
}

const ends: Array<() => void> = [];
const frame = globalThis.requestAnimationFrame;
beforeEach(() => {
    globalThis.requestAnimationFrame = ((run: FrameRequestCallback) => Number(setTimeout(run, 0))) as typeof requestAnimationFrame;
});
afterEach(() => {
    for (const end of ends.splice(0)) end();
    globalThis.requestAnimationFrame = frame;
});

/** A page with this patch, put together as `webCore.ts` and `ojWebProcessor.ts` do. */
async function page(patch: string, held: Record<string, Uint8Array> = {}, door?: CameraDoor) {
    const bundle = await loadBundle('', 'wobble', files);
    const raw = new WebEngine(bundle.engine);
    expect(raw.loadKinds(modulesFor(bundle.kinds, 'sound'))).toEqual([]);
    expect(bootProject(raw, { patch }, 'page-p', RATE).problems).toEqual([]);
    const engine = new GuardedEngine(raw, (why) => expect.unreachable(why));
    const workers: NearWorker[] = [];
    const pictures = new WebPictures(bundle.engine, bundle.kinds, async (hash) => held[hash] ?? null, () => {
        const worker = new NearWorker();
        workers.push(worker);
        return worker as unknown as Worker;
    }, door);
    pictures.named = (names) => hub.videosAre(names);
    const link: PictureLink = new PictureLink(
        engine,
        RATE,
        () => pictures.start((port) => link.connect(port as unknown as Parameters<PictureLink['connect']>[0]), (why) => link.ended(why)),
        (lines) => hub.said(lines),
    );
    const give = (hashes: string[]) => hashes.forEach((hash) => held[hash] && link.give(hash, held[hash].slice()));
    const hub: WebHub = new WebHub(link, 'word', () => ({ rate: RATE, running: true, latencyMs: 0, played: 0 }), {
        aside: (line) => pictures.answer(line),
        lacking: give,
    });
    const session = new CoreSession({
        url: 'page:',
        word: 'word',
        reconnect: false,
        pictures,
        socket: () => {
            const channel = new MessageChannel();
            servePort(hub, channel.port2 as unknown as Parameters<typeof servePort>[1]);
            return new PortSocket(channel.port1 as unknown as ConstructorParameters<typeof PortSocket>[0]);
        },
    });
    ends.push(() => (session.close(), pictures.close()));
    await session.connect();
    give(lackingOf(engine).lacking);
    /** Play until `done`, a hundredth of a second and a turn of the event loop at a time; the loudest sample heard. */
    const play = async (done: () => boolean, most = 400): Promise<number> => {
        let loudest = 0;
        for (let i = 0; i < most && !done(); i++) {
            for (let b = 0; b < 4; b++) {
                for (const sample of engine.block(BLOCK)!.samples) loudest = Math.max(loudest, Math.abs(sample));
                link.ran();
                hub.tick(BLOCK, RATE);
            }
            await new Promise((resolve) => setTimeout(resolve, 1));
        }
        expect(done(), 'it did not come').toBe(true);
        return loudest;
    };
    /** Play this many hundredths of a second. */
    const wait = (turns: number) => play(() => turns-- <= 0, turns + 1);
    const follow = (ref: string, side = THUMB_SIDE) => {
        const seen: ShownPicture[] = [];
        ends.push(pictures.follow(ref, side, (picture) => seen.push(picture)));
        return seen;
    };
    return { session, engine, workers, play, wait, follow };
}

const colourOf = (picture: ShownPicture | undefined, from = 0) => (picture && picture !== 'empty' ? [...picture.rgba.slice(from).slice(0, 4)] : null);

describe.skipIf(skip)('the pictures of a page', () => {
    it('come from a worker that starts with the first one, as a served engine gives them, to the feed the cards read', async () => {
        const { session, workers, play, wait } = await page('');
        await wait(5);
        expect(workers).toHaveLength(0);
        const made = await session.edit(['node art picture.plasma seed=3 width=320 height=180', 'node show picture.out', 'wire art.picture -> show.picture']);
        expect(made.ok, made.reasons.join('; ')).toBe(true);
        const feed = new PictureFeed(session, 'art.picture', THUMB_SIDE);
        const stop = feed.follow();
        await play(() => feed.get().picture !== null);
        expect(workers).toHaveLength(1);
        const shown = feed.get().picture!;
        // 320 by 180 at 256 at most: one pixel in two.
        expect([shown.width, shown.height]).toEqual([160, 90]);
        expect(shown.rgba.some((byte, i) => i % 4 !== 3 && byte !== 0)).toBe(true);
        // A picture that stands still is said once.
        const { version } = feed.get();
        await wait(20);
        expect(feed.get().version).toBe(version);
        stop();

        // Asked for in a line, whole and 16 px wide: one pixel in every 20 of it, from the top left.
        const read = async (side: number) => {
            const answer = await session.request(`pixels art.picture ${side}`);
            expect(answer.ok, answer.reasons.join('; ')).toBe(true);
            return parsePixels(answer.lines.find((l) => l.head === 'pixels')!.rest) as CorePicture;
        };
        const whole = await read(1024);
        expect([whole.width, whole.height]).toEqual([320, 180]);
        const probe = await read(PROBE_SIDE);
        expect([probe.width, probe.height]).toEqual([16, 9]);
        for (let y = 0; y < 9; y++) {
            for (let x = 0; x < 16; x++) {
                const from = (y * 20 * 320 + x * 20) * 4;
                expect([...probe.rgba.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)]).toEqual([...whole.rgba.slice(from, from + 4)]);
            }
        }
        expect((await session.request('pixels art.picture 0')).reasons).toEqual(['the longest side is a number from 1 to 1024']);
        // Its size is watched as any output is.
        const size = await session.request('watch art.picture');
        expect(size.lines.find((l) => l.head === 'value')?.rest).toBe('art.picture picture 320x180');

        // A kind that runs a worker is not in a page, and cannot be added to it.
        for (const kind of ['picture.openai', 'picture.codex', 'picture.comfyui']) {
            expect(session.kinds.has(kind)).toBe(false);
            expect((await session.edit([`node gen ${kind}`])).ok).toBe(false);
        }
    });

    it('are what a camera of the page sees, until its node goes', async () => {
        const camera = fakeCameras(['Webcam']);
        const { session, play, follow } = await page('node cam video.in\nset cam.side 640', {}, camera.door);
        const shown = follow('cam.picture');
        await play(() => camera.open.length === 1);
        expect(camera.asked).toEqual([{ width: { ideal: 640 }, frameRate: { ideal: 30 } }]);
        await play(() => (camera.frame(200), colourOf(shown.at(-1))?.[0] === 200));
        expect((await session.videos())?.names).toEqual(['Webcam']);
        await session.request('watch cam.said');
        await play(() => session.values.get('cam.said') === '"Webcam 1280x720"');
        // Held, it keeps the frame it has.
        expect((await session.edit(['set cam.live 0'])).ok).toBe(true);
        let turns = 0;
        await play(() => (camera.frame(90), ++turns > 60));
        expect(colourOf(shown.at(-1))?.[0]).toBe(200);
        // The last node of a camera shuts it.
        expect((await session.edit(['del cam'])).ok).toBe(true);
        await play(() => camera.open.length === 0);
    });

    it('answer a question that comes before the patch once it is there', async () => {
        const bundle = await loadBundle('', 'wobble', files);
        const said: PageHears[] = [];
        const pictures = new PictureEngine(bundle.engine, bundle.kinds, { sound: () => {}, page: (message) => said.push(message), photo, camera: seen });
        pictures.ask({ type: 'ask', id: 7, line: 'pixels art.picture 8' });
        expect(said).toEqual([]);
        pictures.hear({ patch: 'node art picture.plasma\n', own: '', rate: RATE });
        // Not made yet, which is no reason to say that it cannot be shown.
        expect(said).toEqual([{ type: 'answer', id: 7, text: 'pixels art.picture 0x0\nok' }]);
    });

    it('answer a question about what an edit has just made, on whichever way it comes first', async () => {
        const { session, wait, follow, workers } = await page('node art picture.fill colour=1,0,0,1');
        follow('art.picture');
        await wait(20);
        // No block of sound is played in between: the audio thread has not run what it says is in the patch.
        expect((await session.edit(['node more picture.fill colour=0,1,0,1'])).ok).toBe(true);
        expect((await session.request('pixels more.picture 8')).ok).toBe(true);

        const near = workers[0] as unknown as { pictures: PictureEngine; onmessage(event: { data: PageHears }): void };
        const answers: PageHears[] = [];
        near.onmessage = ({ data }) => void (data.type === 'answer' && answers.push(data));
        near.pictures.ask({ type: 'ask', id: 901, line: 'pixels late.picture 8' });
        near.pictures.ask({ type: 'ask', id: 902, line: 'pixels nobody.picture 8' });
        near.pictures.hear({ say: 'node late picture.fill' });
        await expect.poll(() => answers).toEqual([
            { type: 'answer', id: 901, text: 'pixels late.picture 0x0\nok' },
            { type: 'answer', id: 902, text: "why there is no node 'nobody' that runs\nrefused" },
        ]);
    });

    it('follow a number made with the sound, and give one back to it', async () => {
        const patch = [
            'node lfo ctl.lfo rate=2',
            'node art picture.fill colour=1,1,1,1',
            'wire lfo.value -> art.blend',
            'node light picture.average',
            'wire art.picture -> light.picture',
            'node osc audio.saw level=0',
            'node out audio.out',
            'wire osc.audio -> out.audio',
            'wire light.brightness -> osc.level',
        ].join('\n');
        const { play, follow } = await page(patch);
        const seen = follow('art.picture');
        const loudest = await play(() => new Set(seen.map((picture) => String(colourOf(picture, -4)))).size > 8);
        // The saw is as loud as the picture is bright.
        expect(loudest).toBeGreaterThan(0.05);
    });

    it('take an edit in while one is made, and the worker that lost the patch is told it whole', async () => {
        const { session, play, follow, workers } = await page('node art picture.fill colour=1,0,0,1');
        const seen = follow('art.picture');
        await play(() => String(colourOf(seen.at(-1))) === '255,0,0,255');
        expect((await session.edit(['node more picture.plasma', 'set art.colour 0,1,0,1'])).ok).toBe(true);
        await play(() => String(colourOf(seen.at(-1))) === '0,255,0,255');
        // It holds another patch now, whatever the reason.
        const near = workers[0] as unknown as { pictures: PictureEngine };
        near.pictures.hear({ say: 'del more' });
        expect((await session.edit(['set art.colour 0,0,1,1'])).ok).toBe(true);
        await play(() => String(colourOf(seen.at(-1))) === '0,0,255,255');
        expect(workers).toHaveLength(1);
    });

    it('show a photo, and say why one cannot be read', async () => {
        const good = new TextEncoder().encode('a photo');
        const bad = new TextEncoder().encode('no photo');
        const [a, b] = await Promise.all([good, bad].map((bytes) => files.sha256(bytes.slice().buffer)));
        const { session, play, follow, engine } = await page(`node me picture.file file=blob:${a}\nnode show picture.out\nwire me.picture -> show.picture`, { [a!]: good, [b!]: bad });
        const failed: string[] = [];
        session.on('failed', (why) => failed.push(why));
        const seen = follow('me.picture');
        await play(() => String(colourOf(seen.at(-1))) === '255,0,0,255');
        expect(lackingOf(engine).lacking).toEqual([]);
        // Until the bytes of a new file are here there is no picture.
        expect((await session.edit([`set me.file blob:${b}`])).ok).toBe(true);
        await play(() => failed.length > 0);
        expect(failed).toEqual(["node 'me' cannot read its file: this browser does not read this file as a picture"]);
        expect((await session.edit([`set me.file blob:${a}`])).ok).toBe(true);
        await play(() => String(colourOf(seen.at(-1))) === '255,0,0,255');
    });

    it('stop with their worker, not with the sound, and come back with the next edit', async () => {
        const { session, workers, play, wait, follow } = await page('node art picture.fill colour=1,0,0,1\nnode osc audio.saw\nnode out audio.out\nwire osc.audio -> out.audio');
        const failed: string[] = [];
        session.on('failed', (why) => failed.push(why));
        const seen = follow('art.picture');
        await play(() => seen.length > 0);
        workers[0]!.onerror?.({ message: 'unreachable', preventDefault() {} });
        expect(await wait(30)).toBeGreaterThan(0.05);
        expect(failed).toEqual(['the pictures stopped: unreachable']);
        expect((await session.request('pixels art.picture')).lines[0]?.rest).toBe('art.picture 0x0');
        expect((await session.edit(['set art.colour 0,1,0,1'])).ok).toBe(true);
        await play(() => String(colourOf(seen.at(-1))) === '0,255,0,255');
        expect(workers).toHaveLength(2);
    });
});
