/**
 * A render in a page, for real: the staged `oj-web` and kinds render a patch
 * and its song as the page's worker does (`webRenderJob.ts`, behind
 * `renderInPage`), and the file is compared with the one `oj render` writes
 * of the same patch and song on this computer. Skips (and says so) when
 * nothing is staged or no `oj` is built; `OJ_REQUIRED=1` makes that an error.
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { writeWav } from '../../coreSamples';
import { OJ, engineEnv, skipWithoutOj } from '../../__tests__/ojBinary';
import { loadBundle, type Fetcher, type WebBundle } from '../webAssets';
import { SoundFiles } from '../soundFiles';
import { WebEngine } from '../webEngine';
import { renderInPage, setRenderSource } from '../webRender';
import { soundDecoder, type WorkerMaker } from '../webDecode';
import { runRender, type RenderJob, type RenderNews } from '../webRenderJob';

const STAGED = join(process.cwd(), 'public', 'core-web');
const skip = skipWithoutOj(existsSync(join(STAGED, 'index.json')) && OJ !== undefined, 'the engine for a page and `oj`: `bun run build:core-web`');

const files: Fetcher = {
    async get(url) {
        const bytes = readFileSync(join(STAGED, url.replace(/^staged:\//, '')));
        return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
    async sha256(bytes) {
        return createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
    },
};

const RATE = 48000;
let staged: Promise<WebBundle> | null = null;
const bundle = () => (staged ??= loadBundle('staged:/', 'wobble', files));

/** Two tracks: notes into a synth through a reverb, and a sound file as an audio clip. */
const WHOLE = [
    'node t ctl.transport bpm=120',
    'node bass timeline.track',
    'node drums timeline.track',
    'node synth audio.poly attack=0.001 release=0.05',
    'node room audio.reverb',
    'node mix audio.mix',
    'node out audio.out',
    'wire bass.notes -> synth.notes',
    'wire synth.audio -> room.audio',
    'wire room.audio -> mix.a',
    'wire drums.audio -> mix.b',
    'wire mix.audio -> out.audio',
    '',
].join('\n');

/** A sound of a fifth of a second: a falling tone. */
function tone(): Uint8Array {
    const samples = new Float32Array(RATE / 5);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.4 * (1 - i / samples.length) * Math.sin((2 * Math.PI * 330 * i) / RATE);
    return writeWav([samples], RATE);
}

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function song(hash: string): string {
    return [
        'node song song name="Test" ppq=960',
        'node bass track name="Bass"',
        'node drums track name="Drums"',
        'node m0 midi len=3840',
        'node m0.n0 note of="m0" at=0 len=480 key=57',
        'node m0.n3 note of="m0" at=2880 len=960 key=67',
        'node c0 clip track="bass" source="m0" at=960 start=960 len=2880',
        `node a audio sound=blob:${hash}:tone.wav`,
        'node c1 clip track="drums" source="a" at=0 len=480',
        'node c2 clip track="drums" source="a" at=1920 len=480',
        '',
    ].join('\n');
}

const scratch = mkdtempSync(join(tmpdir(), 'oj-page-render-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** The file `oj render` writes of the patch and its song, with the sound beside the patch. */
function desktop(patch: string, songText: string, blobs: Record<string, Uint8Array>, args: string[]): Uint8Array {
    const dir = mkdtempSync(join(scratch, 'desk-'));
    const path = join(dir, 'p.oj');
    writeFileSync(path, patch);
    writeFileSync(`${path}.song`, songText);
    mkdirSync(`${path}.blobs`);
    for (const [hash, bytes] of Object.entries(blobs)) writeFileSync(join(`${path}.blobs`, hash), bytes);
    const out = join(dir, 'out');
    execFileSync(OJ!, ['render', path, '--song', ...args, '--out', out], { env: engineEnv({ OJ_BLOBS: '' }), stdio: 'pipe' });
    return new Uint8Array(readFileSync(out));
}

/** The file the page's worker makes of a job, and what it said. */
async function page(job: Omit<RenderJob, 'kinds'>): Promise<{ file: Uint8Array; news: RenderNews[] }> {
    const { engine, files, kinds } = await bundle();
    const news: RenderNews[] = [];
    await runRender(new WebEngine(engine.slice(0)), new SoundFiles(await files()), { ...job, kinds }, (said) => news.push(said));
    const end = news[news.length - 1]!;
    if (end.type !== 'rendered') return { file: new Uint8Array(), news };
    const parts = [end.head, ...news.flatMap((n) => (n.type === 'piece' ? [n.bytes] : [])), end.last];
    const file = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
        file.set(part, at);
        at += part.length;
    }
    return { file, news };
}

/**
 * A worker as `renderInPage` makes one, run in this process: the messages
 * go to `runRender` with a real engine, and the news comes back on a later
 * turn, as a worker's does.
 */
const inProcess: WorkerMaker = () => {
    const worker = {
        onmessage: null as ((event: MessageEvent) => void) | null,
        onerror: null,
        terminated: false,
        postMessage(data: { type: string; engine: ArrayBuffer; files?: ArrayBuffer; job: RenderJob }) {
            setTimeout(() => void runRender(new WebEngine(data.engine), data.files ? new SoundFiles(data.files) : null, data.job, (news) => setTimeout(() => !worker.terminated && worker.onmessage?.({ data: news } as MessageEvent))));
        },
        terminate() {
            worker.terminated = true;
        },
    };
    return worker as unknown as Worker;
};

describe.skipIf(skip)('a render in a page', () => {
    it.each([
        ['24-bit WAV', 'render song tail=0.5 rate=48000 bits=24 format=wav', ['--tail', '0.5', '--rate', '48000', '--bits', '24', '--format', 'wav']],
        ['16-bit WAV, dithered', 'render song tail=0.25 rate=44100 bits=16 format=wav', ['--tail', '0.25', '--rate', '44100', '--bits', '16', '--format', 'wav']],
        ['32-bit float WAV', 'render song tail=auto rate=48000 bits=32f format=wav', ['--tail', 'auto', '--rate', '48000', '--bits', '32f', '--format', 'wav']],
        ['24-bit FLAC', 'render song tail=0.5 rate=48000 bits=24 format=flac', ['--tail', '0.5', '--rate', '48000', '--bits', '24', '--format', 'flac']],
        ['24-bit WAV, with a master whose sound comes late', 'render song tail=0.5 rate=48000 bits=24 format=wav', ['--tail', '0.5', '--rate', '48000', '--bits', '24', '--format', 'wav'], 'node m audio.master\nnode t ctl.transport bpm=120'],
        ['32-bit float WAV, late and rung out', 'render song tail=auto rate=48000 bits=32f format=wav', ['--tail', 'auto', '--rate', '48000', '--bits', '32f', '--format', 'wav'], 'node m audio.master\nnode t ctl.transport bpm=120'],
        ['16-bit FLAC, its transport waiting for play', 'render song tail=0.5 rate=48000 bits=16 format=flac', ['--tail', '0.5', '--rate', '48000', '--bits', '16', '--format', 'flac'], 'node t ctl.transport bpm=120 autoplay=0'],
    ])('writes the song as %s, byte for byte the file oj render writes', async (_, request, args, transport?: string) => {
        const given = transport ? WHOLE.replace('node t ctl.transport bpm=120', transport) : WHOLE;
        const PATCH = transport?.includes('audio.master') ? given.replace('wire mix.audio -> out.audio', 'wire mix.audio -> m.audio\nwire m.audio -> out.audio') : given;
        const wav = tone();
        const hash = sha(wav);
        const blobs = { [hash]: wav };
        const made = await page({ patch: PATCH, song: song(hash), blobs, request });
        const end = made.news[made.news.length - 1]!;
        expect(end.type, JSON.stringify(end)).toBe('rendered');
        if (end.type !== 'rendered') return;
        expect(end.notes).toEqual([]);
        expect(end.line).toMatch(/ main=2\.000000 /);
        expect(Number(/ bytes=(\d+)/.exec(end.line)?.[1])).toBe(made.file.length);
        const theirs = desktop(PATCH, song(hash), blobs, args);
        expect(made.file.length).toBe(theirs.length);
        expect(sha(made.file)).toBe(sha(theirs));
        // Not silence by chance: the synth and the sound are both in it.
        expect(Number(/ peak=([\d.]+)/.exec(end.line)?.[1])).toBeGreaterThan(0.05);
    });

    it('renders one track alone, the same bytes as the desktop, past the master', async () => {
        const sound = tone();
        const hash = sha(sound);
        const patch = `${WHOLE.replace('wire mix.audio -> out.audio\n', '')}node m audio.master gain=12\nwire mix.audio -> m.audio\nwire m.audio -> out.audio\n`;
        const job = { patch, song: song(hash), blobs: { [hash]: sound } };
        const files: Uint8Array[] = [];
        for (const only of ['bass', 'drums']) {
            const { file, news } = await page({ ...job, request: `render song tail=0.5 only=${only}` });
            expect(file.length, JSON.stringify(news.at(-1))).toBeGreaterThan(44);
            expect(sha(file)).toBe(sha(desktop(patch, song(hash), { [hash]: sound }, ['--tail', '0.5', '--only', only])));
            files.push(file);
        }
        expect(sha(files[0]!)).not.toBe(sha(files[1]!));
        const { news } = await page({ ...job, request: 'render song only=piano' });
        expect(news.at(-1)).toMatchObject({ type: 'failed', why: expect.stringContaining("no track 'piano'") });
    }, 60_000);

    it('plays a song in a player on the beat, byte for byte the file oj render writes', async () => {
        // Two seconds of a click every half second, at a rate of its own.
        const samples = new Float32Array(44100 * 2);
        for (let i = 0; i < samples.length; i++) {
            const at = i % 22050;
            samples[i] = 0.6 * Math.exp(-at / 400) * Math.sin(at * 0.3);
        }
        const wav = writeWav([samples], 44100);
        const hash = sha(wav);
        const patch = `node t ctl.transport bpm=126\nnode deck audio.player song=blob:${hash}:loop.wav repeat=1\nnode go ctl.pulse rate=0.1\nnode out audio.out\nwire go.tick -> deck.play\nwire deck.audio -> out.audio\n`;
        const made = await page({ patch, song: '', blobs: { [hash]: wav }, request: 'render 3 rate=48000 bits=24 format=wav' });
        const end = made.news.at(-1)!;
        expect(end.type, JSON.stringify(end)).toBe('rendered');
        if (end.type !== 'rendered') return;
        expect(end.notes).toEqual([]);
        expect(Number(/ peak=([\d.]+)/.exec(end.line)?.[1])).toBeGreaterThan(0.3);
        const dir = mkdtempSync(join(scratch, 'player-'));
        writeFileSync(join(dir, 'p.oj'), patch);
        mkdirSync(join(dir, 'p.oj.blobs'));
        writeFileSync(join(dir, 'p.oj.blobs', hash), wav);
        execFileSync(OJ!, ['render', join(dir, 'p.oj'), '--seconds', '3', '--rate', '48000', '--bits', '24', '--out', join(dir, 'out')], { env: engineEnv({ OJ_BLOBS: '' }), stdio: 'pipe' });
        expect(sha(made.file)).toBe(sha(new Uint8Array(readFileSync(join(dir, 'out')))));
    });

    it('renders seconds of a patch with no song', async () => {
        const made = await page({ patch: 'node tone audio.sine freq=440 level=0.2\nnode out audio.out\nwire tone.audio -> out.audio\n', song: '', blobs: {}, request: 'render 0.5 rate=48000 bits=16' });
        const end = made.news[made.news.length - 1]!;
        expect(end.type).toBe('rendered');
        expect(made.file.length).toBe(44 + 24000 * 2);
    });

    it('says why a song with no clip, a patch with no output, or a file name is not rendered', async () => {
        const failed = async (job: Omit<RenderJob, 'kinds'>) => {
            const end = (await page(job)).news.at(-1)!;
            return end.type === 'failed' ? end.why : `not failed: ${end.type}`;
        };
        expect(await failed({ patch: WHOLE, song: 'node song song\n', blobs: {}, request: 'render song' })).toMatch(/no clip/);
        expect(await failed({ patch: 'node t ctl.transport\n', song: '', blobs: {}, request: 'render 1' })).toMatch(/audio\.out/);
        expect(await failed({ patch: WHOLE, song: '', blobs: {}, request: 'render 1 name=x.wav' })).toMatch(/download/);
    });

    it('says a sound the page does not hold, and renders the rest', async () => {
        const hash = sha(tone());
        const made = await page({ patch: WHOLE, song: song(hash), blobs: {}, request: 'render song tail=0' });
        const end = made.news.at(-1)!;
        expect(end.type).toBe('rendered');
        if (end.type === 'rendered') expect(end.notes.join(' ')).toMatch(/does not hold its bytes/);
    });

    it('says a sound there is no room for, and renders the rest', async () => {
        const { engine: module, files, kinds } = await bundle();
        const wav = tone();
        const engine = new WebEngine(module);
        engine.giveSound = () => 'why there is no room for it\nrefused';
        const news: RenderNews[] = [];
        await runRender(engine, new SoundFiles(await files()), { kinds, patch: WHOLE, song: song(sha(wav)), blobs: { [sha(wav)]: wav }, request: 'render song tail=0' }, (one) => news.push(one));
        const end = news.at(-1)!;
        expect(end.type).toBe('rendered');
        if (end.type === 'rendered') expect(end.notes.join(' ')).toMatch(/no room for it/);
    });

    it('hands the page the file as one Blob, with progress, and stops when cancelled', async () => {
        const { engine, files, kinds } = await bundle();
        const wav = tone();
        const hash = sha(wav);
        setRenderSource({ engine, files, kinds, snapshot: async () => ({ patch: WHOLE, song: song(hash) }), bytes: async (h) => (h === hash ? wav : null) });
        try {
            const progress: number[] = [];
            const done = await renderInPage({ length: 'song', tail: 0.5, rate: 48000, bits: '24', format: 'wav' }, 'Test.wav', { onProgress: (f) => progress.push(f) }, inProcess).done;
            expect(done.status).toBe('rendered');
            if (done.status !== 'rendered') return;
            expect(done.rendered.frames).toBe(120000);
            expect(done.rendered.path).toBe('Test.wav');
            expect(done.file.type).toBe('audio/wav');
            const theirs = desktop(WHOLE, song(hash), { [hash]: wav }, ['--tail', '0.5', '--rate', '48000', '--bits', '24']);
            expect(sha(new Uint8Array(await done.file.arrayBuffer()))).toBe(sha(theirs));
            // The source's bytes were copied, not handed over: the page keeps its own.
            expect(engine.byteLength).toBeGreaterThan(0);
            expect(wav.byteLength).toBeGreaterThan(0);

            const running = renderInPage({ length: 'song', tail: 0.5 }, 'Test.wav', {}, inProcess);
            running.cancel();
            expect((await running.done).status).toBe('cancelled');
        } finally {
            setRenderSource(null);
        }
        const none = await renderInPage({ length: 'song' }, 'x.wav', {}, inProcess).done;
        expect(none.status).toBe('failed');
    });

    it('gives the render the bytes that only the patch inside a kind names', async () => {
        const { engine, files, kinds } = await bundle();
        const impulse = tone();
        const hash = sha(impulse);
        const room = { id: 't.room', manifest: 'kind t.room\nin audio stream -> c.audio\nout audio stream <- c.audio\n', inside: `node c audio.convolution impulse=blob:${hash}:hall.wav\n` };
        const patch = 'node tone audio.sine freq=440 level=0.2\nnode r t.room\nnode out audio.out\nwire tone.audio -> r.audio\nwire r.audio -> out.audio\n';
        setRenderSource({ engine, files, kinds: [...kinds, room], snapshot: async () => ({ patch, song: '' }), bytes: async (h) => (h === hash ? impulse : null) });
        try {
            const done = await renderInPage({ length: 0.5, rate: 48000, bits: '16', format: 'wav' }, 'Room.wav', {}, inProcess).done;
            expect(done.status, JSON.stringify(done)).toBe('rendered');
            expect(done.notes).toEqual([]);
            if (done.status === 'rendered') expect(done.rendered.peak).toBeGreaterThan(0.01);
        } finally {
            setRenderSource(null);
        }
    });

    it('decodes a sound off the audio thread, as the engine that plays wants it', async () => {
        const { files } = await bundle();
        const decodeWorker: WorkerMaker = () => {
            let held: SoundFiles | null = null;
            const worker = {
                onmessage: null as ((event: MessageEvent) => void) | null,
                onerror: null,
                postMessage(data: { id: number; files?: ArrayBuffer; hash: string; bytes: Uint8Array }) {
                    if (data.files) held = new SoundFiles(data.files);
                    const decoded = held!.decode(data.hash, data.bytes);
                    setTimeout(() => worker.onmessage?.({ data: { type: 'decoded', id: data.id, ...decoded } } as MessageEvent));
                },
                terminate() {},
            };
            return worker as unknown as Worker;
        };
        const decoder = soundDecoder(files, decodeWorker);
        const wav = tone();
        const decoded = await decoder.decode(sha(wav), wav);
        expect('why' in decoded ? decoded.why : decoded.line).toMatch(new RegExp(`^sound ${sha(wav)} frames=9600 rate=48000 channels=1 peaks=`));
        if (!('why' in decoded)) expect(decoded.sound.samples.length).toBe(9600);
        expect(await decoder.decode(sha(wav), new Uint8Array([1, 2]))).toHaveProperty('why');
        decoder.close();
    });

    it('says a sound is only absent when what reads files cannot be fetched, and decodes it once it can', async () => {
        let offline = true;
        const workers: { jobs: { id: number; files?: ArrayBuffer }[] }[] = [];
        const decoder = soundDecoder(
            async () => {
                if (offline) throw new Error('no network');
                return new ArrayBuffer(4);
            },
            () => {
                const worker = {
                    jobs: [] as { id: number; files?: ArrayBuffer }[],
                    onmessage: null as ((event: MessageEvent) => void) | null,
                    postMessage(job: { id: number; files?: ArrayBuffer }) {
                        worker.jobs.push(job);
                        setTimeout(() => worker.onmessage?.({ data: { type: 'decoded', id: job.id, line: 'sound', sound: {} } } as MessageEvent));
                    },
                    terminate() {},
                };
                workers.push(worker);
                return worker as unknown as Worker;
            },
        );
        expect(await decoder.decode('ab', new Uint8Array(1))).toMatchObject({ absent: true, why: expect.stringContaining('no network') });
        expect(workers).toEqual([]);
        offline = false;
        // Two at once: what reads them goes with the first alone.
        await Promise.all([decoder.decode('ab', new Uint8Array(1)), decoder.decode('cd', new Uint8Array(1))]);
        expect(workers[0]!.jobs.map((job) => !!job.files)).toEqual([true, false]);
        decoder.close();
    });
});
