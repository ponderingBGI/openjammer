/**
 * The page's AudioWorklet processor on the real engine (`public/core-web`, as
 * `bun run build:core-web` stages it), driven as the page drives it: boot,
 * a client on a channel, blocks of sound. Then the engine traps, as a panic
 * in `oj-web` traps: the processor says so once, plays silence, refuses
 * every request with why, and answers every question asked of it, so the
 * page shows `No engine` and nothing waits forever. Skips (and says so) when
 * nothing is staged; `OJ_REQUIRED=1` makes that an error.
 */

import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { skipWithoutOj } from '../../__tests__/ojBinary';
import { MadeSounds, type MadeSound } from '../webMade';
import { readWav, writeWav } from '../../coreSamples';
import { loadBundle, type Fetcher, type WebBundle } from '../webAssets';
import { SoundFiles } from '../soundFiles';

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

interface Processor {
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

/** The AudioWorklet's globals, as the processor reads them from its scope. */
let Made: (new () => Processor) | null = null;
const scope = globalThis as Record<string, unknown>;
const ends: MessagePort[] = [];

beforeAll(async () => {
    scope.sampleRate = 48000;
    scope.AudioWorkletProcessor = class {
        readonly port: MessagePort;
        readonly far: MessagePort;
        constructor() {
            const channel = new MessageChannel();
            this.port = channel.port1;
            this.far = channel.port2;
            ends.push(channel.port1, channel.port2);
        }
    };
    scope.registerProcessor = (_name: string, made: new () => Processor) => {
        Made = made;
    };
    await import('../ojWebProcessor');
});

afterAll(() => {
    for (const port of ends) port.close();
    delete scope.AudioWorkletProcessor;
    delete scope.registerProcessor;
    delete scope.sampleRate;
});

/** Messages from one port, waited for by what they say. */
function listen(port: MessagePort) {
    const heard: unknown[] = [];
    const waiters: Array<() => void> = [];
    port.onmessage = (event: MessageEvent) => {
        heard.push(event.data);
        for (const wake of waiters.splice(0)) wake();
    };
    const next = async <T,>(match: (data: T) => boolean): Promise<T> => {
        for (;;) {
            const found = heard.findIndex((data) => match(data as T));
            if (found >= 0) return heard.splice(found, 1)[0] as T;
            await new Promise<void>((wake) => waiters.push(wake));
        }
    };
    return { heard, next };
}

/** One output of two channels, as the page gives it; filled so that silence is seen to be written. */
const block = () => [[new Float32Array(128).fill(9), new Float32Array(128).fill(9)]];
const left = (outputs: Float32Array[][]) => outputs[0]![0]!;
const right = (outputs: Float32Array[][]) => outputs[0]![1]!;

describe.skipIf(skip)('the engine in a page, on its audio thread', () => {
    let bundle: WebBundle;
    beforeAll(async () => {
        bundle = await loadBundle('', 'wobble', files);
    });

    it('plays, and once the engine traps it plays silence, says so once, and leaves nobody waiting', async () => {
        const processor = new Made!() as Processor & { far: MessagePort };
        const page = listen(processor.far);
        processor.far.postMessage({ type: 'boot', engine: bundle.engine.slice(0), addons: bundle.addons, chosen: '', kinds: bundle.kinds, start: { patch: bundle.patch }, peer: 'page-test', readOnly: false, word: 'w', latencyMs: 0 });
        await page.next<{ type: string }>((m) => m.type === 'booted');

        // A client, as CoreSession talks to it.
        const channel = new MessageChannel();
        ends.push(channel.port1, channel.port2);
        processor.far.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2]);
        const client = listen(channel.port1);
        channel.port1.postMessage('hello oj 1 w');
        expect(await client.next<string>(() => true)).toBe('ok oj 1');

        // Which add-ons are on is kept by the page, and heard of when another tab changed it.
        channel.port1.postMessage('addon add synths');
        expect(await page.next<{ type: string }>((m) => m.type === 'addons')).toEqual({ type: 'addons', chosen: 'add synths\n' });
        expect(await client.next<string>(() => true)).toBe('addons changed');
        expect(await client.next<string>(() => true)).toBe('ok');
        processor.far.postMessage({ type: 'addons', chosen: '' });
        expect(await client.next<string>(() => true)).toBe('addons changed');

        let out = block();
        processor.process([], out);
        let loudest = 0;
        for (let i = 0; i < 200; i++) {
            out = block();
            expect(processor.process([], out)).toBe(true);
            for (const s of left(out)) loudest = Math.max(loudest, Math.abs(s));
        }
        expect(loudest).toBeGreaterThan(0.001);

        // The module traps. Its block stands in for it: a trap is a throw out of the export.
        const guarded = (processor as unknown as { engine: { engine: { block: () => never } } }).engine;
        guarded.engine.block = () => {
            throw new WebAssembly.RuntimeError('unreachable');
        };
        out = block();
        expect(processor.process([], out)).toBe(true);
        expect([...left(out), ...right(out)].every((s) => s === 0)).toBe(true);
        const failed = await page.next<{ type: string; reasons: string[] }>((m) => m.type === 'failed');
        expect(failed.reasons).toEqual(['the engine in this page stopped: unreachable']);

        // Every block after is silence, and it is said once.
        for (let i = 0; i < 5; i++) {
            out = block();
            expect(processor.process([], out)).toBe(true);
            expect(left(out).every((s) => s === 0)).toBe(true);
        }

        // A client's edit is refused with why; a question is answered with why.
        channel.port1.postMessage('set osc.level 0');
        expect(await client.next<string>(() => true)).toBe('why the engine in this page stopped: unreachable\nrefused');
        processor.far.postMessage({ type: 'snapshot', ask: 1 });
        expect(await page.next<{ type: string; ask?: number }>((m) => m.ask === 1)).toEqual({ type: 'snapshot', ask: 1, why: 'the engine in this page stopped: unreachable' });
        processor.far.postMessage({ type: 'restore', ask: 2, patch: bundle.patch, layout: '' });
        expect(await page.next<{ type: string; ask?: number }>((m) => m.ask === 2)).toEqual({ type: 'restored', ask: 2, why: 'the engine in this page stopped: unreachable' });
        expect(page.heard.filter((m) => (m as { type: string }).type === 'failed')).toEqual([]);
    });

    it('says once why a sound of the song was refused, as it does of one that could not be decoded', async () => {
        const processor = new Made!() as Processor & { far: MessagePort };
        const page = listen(processor.far);
        processor.far.postMessage({ type: 'boot', engine: bundle.engine.slice(0), addons: bundle.addons, chosen: '', kinds: bundle.kinds, start: { patch: bundle.patch }, peer: 'page-test', readOnly: false, word: 'w', latencyMs: 0 });
        await page.next<{ type: string }>((m) => m.type === 'booted');
        const channel = new MessageChannel();
        ends.push(channel.port1, channel.port2);
        processor.far.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2]);
        const client = listen(channel.port1);
        channel.port1.postMessage('hello oj 1 w');
        expect(await client.next<string>(() => true)).toBe('ok oj 1');

        // No sound has zero channels: refused, as one with no room for it is.
        const hash = 'ab'.repeat(32);
        const refused = { type: 'decoded', hash, sound: { rate: 48000, channels: 0, samples: new Float32Array(8) } };
        processor.far.postMessage(refused);
        processor.far.postMessage(refused);
        processor.far.postMessage({ type: 'decoded', hash: 'cd'.repeat(32), why: 'it is empty' });
        const said: string[] = [];
        while (!said.some((line) => line.includes('it is empty'))) {
            await new Promise((later) => setTimeout(later, 1));
            processor.process([], block());
            said.push(...client.heard.splice(0).filter((line): line is string => typeof line === 'string' && line.includes('cannot be played')));
        }
        expect(said.filter((line) => line.includes(hash))).toHaveLength(1);
    });

    it('gives a player its song a part a block, asked for as the patch names it, and never its file', async () => {
        const wav = writeWav([Float32Array.from({ length: 150_000 }, (_, i) => 0.5 * Math.sin(i * 0.05))], 48000);
        const hash = createHash('sha256').update(wav).digest('hex');
        const processor = new Made!() as Processor & { far: MessagePort };
        const page = listen(processor.far);
        const patch = `node deck audio.player song=blob:${hash}:tone.wav\nnode out audio.out\nwire deck.audio -> out.audio\n`;
        processor.far.postMessage({ type: 'boot', engine: bundle.engine.slice(0), addons: bundle.addons, chosen: '', kinds: bundle.kinds, start: { patch }, peer: 'page-test', readOnly: false, word: 'w', latencyMs: 0 });
        expect(await page.next<{ type: string }>((m) => m.type === 'booted')).toMatchObject({ lacking: [], sounds: [], songs: [hash] });
        const channel = new MessageChannel();
        ends.push(channel.port1, channel.port2);
        processor.far.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2]);
        const client = listen(channel.port1);
        channel.port1.postMessage('hello oj 1 w');
        await client.next<string>((m) => m === 'ok oj 1');

        let parts = 0;
        for (const { news } of new SoundFiles(await bundle.files()).readSong(hash, wav)) {
            if ('part' in news) parts++;
            processor.far.postMessage({ type: 'song', hash, news });
        }
        expect(parts).toBe(3);
        processor.far.postMessage({ type: 'waved', line: `waved ${hash}` });
        expect(await client.next<string>((m) => m.startsWith('waved'))).toBe(`waved ${hash}`);
        const waiting = () => (processor as unknown as { songs: unknown[] }).songs.length;
        expect(waiting()).toBe(4);
        channel.port1.postMessage('fire deck.play');
        await client.next<string>((m) => m === 'ok');
        let loudest = 0;
        for (let i = 1; i <= 100; i++) {
            const out = block();
            processor.process([], out);
            expect(waiting()).toBe(Math.max(0, 4 - i));
            for (const s of left(out)) loudest = Math.max(loudest, Math.abs(s));
        }
        expect(loudest).toBeCloseTo(0.5, 2);
    });

    it('records what comes in to the sample, hands it over in pieces, and plays the take once it is kept', async () => {
        const processor = new Made!() as Processor & { far: MessagePort };
        const page = listen(processor.far);
        const patch = 'node mic audio.in\nnode rec audio.recorder seconds=600\nnode play audio.sample\nnode out audio.out\nwire mic.audio -> rec.audio\nwire play.audio -> out.audio\n';
        processor.far.postMessage({ type: 'boot', engine: bundle.engine.slice(0), addons: bundle.addons, chosen: '', kinds: bundle.kinds, start: { patch }, peer: 'page-test', readOnly: false, word: 'w', latencyMs: 0 });
        processor.far.postMessage({ type: 'sound', running: true, latencyMs: 0 });
        await page.next<{ type: string }>((m) => m.type === 'booted');
        const channel = new MessageChannel();
        ends.push(channel.port1, channel.port2);
        processor.far.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2]);
        const client = listen(channel.port1);
        const ask = async (line: string) => {
            channel.port1.postMessage(line);
            return client.next<string>((said) => /(^|\n)(ok|refused)$/.test(said) || said.startsWith('ok oj'));
        };
        expect(await ask('hello oj 1 w')).toBe('ok oj 1');

        // Noise, no two samples of it alike, so a sample lost, doubled or moved is seen.
        const fed: number[] = [];
        let seed = 1;
        const feed = (blocks: number) => {
            for (let i = 0; i < blocks; i++) {
                const input = Float32Array.from({ length: 128 }, () => (seed = (seed * 48271) % 2147483647) / 2147483647 - 0.5);
                fed.push(...input);
                processor.process([[input]], block());
            }
        };
        feed(3);
        expect(await ask('fire rec.start')).toBe('ok');
        const from = fed.length;
        feed(1000);
        expect(await ask('fire rec.stop')).toBe('ok');
        const to = fed.length;
        feed(1);
        const take = await new Promise<MadeSound>((resolve) => {
            const made = new MadeSounds(async (sound) => resolve(sound));
            // 128,000 samples: fifteen whole pieces, and what is left.
            void (async () => {
                for (let i = 0; i < 16; i++) made.take((await page.next<{ type: string; piece: Uint8Array }>((m) => m.type === 'made')).piece);
            })();
        });
        const wav = readWav(take.bytes);
        if (typeof wav === 'string') throw new Error(wav);
        expect(wav.channels).toBe(1);
        expect(wav.frames).toBe(to - from);
        expect(fed.slice(from, to).every((sample, frame) => wav.at(frame) === sample)).toBe(true);

        // Kept: every client hears of it, and its bytes come back only once something reads them.
        const hash = createHash('sha256').update(take.bytes).digest('hex');
        processor.far.postMessage({ type: 'kept', node: 'rec', hash, seconds: take.seconds });
        expect(await client.next<string>((said) => said.startsWith('recorded'))).toBe(`recorded rec blob:${hash}:rec.wav 2.667`);
        feed(100);
        expect(await ask('watch rec.take')).toBe('value rec.take bytes 0 bytes\nok');
        expect(page.heard.some((m) => (m as { type: string }).type === 'lacking')).toBe(false);
        expect(await ask('wire rec.take -> play.sample')).toMatch(/ok$/);
        feed(100);
        expect(await page.next<{ type: string; hashes: string[] }>((m) => m.type === 'lacking')).toEqual({ type: 'lacking', hashes: [hash] });
        processor.far.postMessage({ type: 'give', hash, bytes: take.bytes.slice() });
        await ask('patch');
        feed(20);
        expect(await ask('watch rec.take')).toBe(`value rec.take bytes ${take.bytes.length} bytes\nok`);
        expect(page.heard.filter((m) => /^(lacking|failed|problem)$/.test((m as { type: string }).type))).toEqual([]);
    });

    it('says why when the engine does not start, and answers a question asked before it would have', async () => {
        const processor = new Made!() as Processor & { far: MessagePort };
        const page = listen(processor.far);
        processor.far.postMessage({ type: 'snapshot', ask: 7 });
        expect(await page.next<{ ask?: number }>((m) => m.ask === 7)).toEqual({ type: 'snapshot', ask: 7, why: 'the engine is not up' });
        processor.far.postMessage({ type: 'boot', engine: new ArrayBuffer(8), addons: [], chosen: '', kinds: [], start: { patch: '' }, peer: 'page-test', readOnly: false, word: 'w', latencyMs: 0 });
        const failed = await page.next<{ type: string; reasons: string[] }>((m) => m.type === 'failed');
        expect(failed.reasons).toHaveLength(1);
        const out = block();
        expect(processor.process([], out)).toBe(true);
    });
});
