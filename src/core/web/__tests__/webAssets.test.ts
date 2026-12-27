/**
 * What the page fetches for its engine, and what it refuses: only files its
 * index lists, in the shapes they may have, with the bytes the index names.
 * And the channel `CoreSession` talks over, and the UTF-8 a worklet needs.
 */

import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { PortSocket } from '../portSocket';
import { decodeUtf8Plain, encodeUtf8Plain } from '../utf8';
import { OTHER_BUILD, loadBundle, loadExample, reachesOutside, readIndex, type Fetcher } from '../webAssets';

const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');

/** A folder of files by name, as a fetcher that records what was asked. */
function folder(files: Record<string, string | Uint8Array>): Fetcher & { asked: string[] } {
    const asked: string[] = [];
    return {
        asked,
        async get(url) {
            asked.push(url);
            const name = url.replace(/^base\//, '');
            if (!(name in files)) throw new Error(`${url}: 404`);
            return new Uint8Array(Buffer.from(files[name] as string)).buffer;
        },
        async sha256(bytes) {
            return createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
        },
    };
}

const SYNTHS = { id: 'synths', title: 'Synths', says: 'Make sound', on: false, start: false, stays: false, desktop: false, kinds: ['audio.saw'], plugins: [], surface: null, opens: [{ ending: '.x', into: 'audio.saw.x', like: null }], needs: [] };
const ADDONS = JSON.stringify([SYNTHS]);
const pack = (...parts: string[]) => new Uint8Array(gzipSync(parts.join('')));
const [SAW, MODULE] = ['kind audio.saw', 'saw'];
const PACK = pack(SAW, MODULE);
const saw = { id: 'audio.saw', manifest: SAW.length, module: { bytes: MODULE.length, memory: 65536, state: 4 } };
/** What an index says of a pack. */
const packed = (bytes: Uint8Array, parts: unknown) => ({ file: 'kinds.pack', sha256: hash(bytes), parts });

function index(over: Record<string, unknown> = {}) {
    return JSON.stringify({
        version: 2,
        engine: { file: 'oj_web.wasm', sha256: hash('engine') },
        files: { file: 'oj_web_files.wasm', sha256: hash('reads files') },
        addons: { file: 'addons.json', sha256: hash(ADDONS) },
        kinds: packed(PACK, [saw]),
        examples: [{ name: 'wobble', patch: { file: 'examples/wobble.oj', sha256: hash('node out audio.out') } }],
        sounds: [],
        ...over,
    });
}

const FILES = {
    'addons.json': ADDONS,
    'oj_web.wasm': 'engine',
    'oj_web_files.wasm': 'reads files',
    'kinds.pack': PACK,
    'examples/wobble.oj': 'node out audio.out',
};

describe('kinds that reach outside', () => {
    it('says why a kind that runs a worker or needs anything stays out of a page', () => {
        expect(reachesOutside('kind audio.saw\nin freq value default=220\nout audio stream')).toBeNull();
        expect(reachesOutside('kind picture.openai\nclock job\nworker python3 -B worker.py\nneeds net')).toBe('it runs a worker program');
        expect(reachesOutside('kind x.y\n  needs net\nout v value')).toBe('it needs net');
        // Whitespace as the manifest's own reader (Rust) has it, U+0085 too.
        expect(reachesOutside('kind x.y\n\u0085needs\u0085net\nout v value')).toBe('it needs net');
        expect(reachesOutside('kind x.y\n\u0085worker python3 w.py')).toBe('it runs a worker program');
        expect(reachesOutside('kind x.y\nneeds env OPENAI_API_KEY')).toBe('it needs env OPENAI_API_KEY');
        // A word inside a line is not a statement.
        expect(reachesOutside('kind x.y\nin needs value default=0')).toBeNull();
    });

    it('refuses an index that lists such a kind, even when every hash is right', async () => {
        const manifest = 'kind audio.saw\nneeds net';
        const bytes = pack(manifest);
        const fetcher = folder({ ...FILES, 'kinds.pack': bytes, 'index.json': index({ kinds: packed(bytes, [{ id: 'audio.saw', manifest: manifest.length }]) }) });
        await expect(loadBundle('base/', 'wobble', fetcher)).rejects.toThrow('audio.saw: it needs net, and a page runs no such kind');
    });
});

describe('the engine’s files', () => {
    it('loads what the index lists when every hash is right', async () => {
        const fetcher = folder({ ...FILES, 'index.json': index() });
        const bundle = await loadBundle('base/', 'wobble', fetcher);
        expect(bundle.patch).toBe('node out audio.out');
        expect(bundle.kinds).toEqual([{ id: 'audio.saw', manifest: SAW, module: new Uint8Array(Buffer.from(MODULE)).buffer, size: { memory: 65536, state: 4 } }]);
        expect(bundle.addons).toEqual([SYNTHS]);
        expect(fetcher.asked.every((url) => url.startsWith('base/'))).toBe(true);
    });

    it('refuses a file whose bytes are not the ones listed', async () => {
        const fetcher = folder({ ...FILES, 'kinds.pack': pack('something else'), 'index.json': index() });
        await expect(loadBundle('base/', 'wobble', fetcher)).rejects.toThrow(/kinds\.pack is not the file/);
    });

    it('takes each kind out of the pack, and refuses one that is longer or shorter than the index says', async () => {
        const [chorus, inside] = ['kind audio.chorus # é', 'node d audio.delay'];
        const bytes = pack(chorus, inside, SAW, MODULE);
        const parts = [{ id: 'audio.chorus', manifest: Buffer.byteLength(chorus), inside: inside.length }, saw];
        const load = (said: unknown) => loadBundle('base/', 'wobble', folder({ ...FILES, 'kinds.pack': bytes, 'index.json': index({ kinds: packed(bytes, said) }) }));
        expect((await load(parts)).kinds.map((k) => [k.manifest, k.inside, k.module?.byteLength])).toEqual([[chorus, inside, undefined], [SAW, undefined, MODULE.length]]);
        await expect(load([parts[0]])).rejects.toThrow(/not as long as its index says/);
        await expect(load([...parts, saw])).rejects.toThrow(/not as long as its index says/);
    });

    it('refuses add-ons that are not listed, not the ones listed, or not of the shape', async () => {
        expect(() => readIndex(index({ addons: undefined }))).toThrow(/not one of its files: addons/);
        expect(() => readIndex(index({ addons: { file: 'oj_web.wasm', sha256: hash('engine') } }))).toThrow(/another file as the add-ons/);
        await expect(loadBundle('base/', 'wobble', folder({ ...FILES, 'addons.json': '[]', 'index.json': index() }))).rejects.toThrow(/addons\.json is not the file/);
        for (const bad of ['{}', JSON.stringify([{ ...SYNTHS, on: 'yes' }]), JSON.stringify([{ ...SYNTHS, opens: [{ ending: '.x' }] }])]) {
            const files = { ...FILES, 'addons.json': bad, 'index.json': index({ addons: { file: 'addons.json', sha256: hash(bad) } }) };
            await expect(loadBundle('base/', 'wobble', folder(files))).rejects.toThrow(/does not list add-ons/);
        }
    });

    it('fetches what reads sound files only when it is asked for, once, and again after a failure', async () => {
        const asked: string[] = [];
        const held: Record<string, string | Uint8Array> = { ...FILES, 'index.json': index(), 'oj_web_files.wasm': 'cut short' };
        const under = folder(held);
        const bundle = await loadBundle('base/', 'wobble', { ...under, get: (url) => (asked.push(url), under.get(url)) });
        const files = () => asked.filter((url) => url.endsWith('oj_web_files.wasm')).length;
        expect(files()).toBe(0);
        await expect(bundle.files()).rejects.toThrow(/oj_web_files\.wasm is not the file/);
        held['oj_web_files.wasm'] = 'reads files';
        expect(new TextDecoder().decode(await bundle.files())).toBe('reads files');
        await bundle.files();
        expect(files()).toBe(2);
    });

    it('refuses an index that would fetch from anywhere but its own folder', () => {
        for (const file of ['../secret', 'https://example.com/x.wasm', '/etc/passwd', 'examples/a/../../x.oj', 'kinds/x.js', 'examples/x.wasm']) {
            expect(() => readIndex(index({ examples: [{ name: 'x', patch: { file, sha256: hash('x') } }] }))).toThrow();
        }
        expect(() => readIndex(index({ engine: { file: 'kinds.pack', sha256: hash('x') } }))).toThrow(/another file as the engine/);
        expect(() => readIndex(index({ files: { file: 'oj_web.wasm', sha256: hash('engine') } }))).toThrow(/another file as what reads sound files/);
        expect(() => readIndex(index({ files: undefined }))).toThrow(/files/);
        expect(() => readIndex(index({ kinds: { ...packed(PACK, []), file: 'addons.json' } }))).toThrow(/another file as the kinds/);
        expect(() => readIndex(index({ kinds: packed(PACK, [{ ...saw, id: '../x' }]) }))).toThrow(/names a kind badly/);
        expect(() => readIndex(index({ kinds: packed(PACK, [{ ...saw, manifest: -1 }]) }))).toThrow(/how long its texts are/);
        expect(() => readIndex(index({ kinds: packed(PACK, [{ ...saw, module: { ...saw.module, state: undefined } }]) }))).toThrow(/size is not said/);
        expect(() => readIndex(index({ version: 1 }))).toThrow(/version 2/);
        // Lists it cannot walk are refused here, not where they are walked.
        for (const over of [{ kinds: undefined }, { examples: undefined }, { kinds: {} }, { examples: 'wobble' }]) {
            expect(() => readIndex(index(over))).toThrow(/lists of kinds and examples/);
        }
        expect(readIndex(index({ kinds: packed(PACK, []), examples: [] })).examples).toEqual([]);
    });

    it('says how to stage the engine when it is not there', async () => {
        await expect(loadBundle('base/', 'wobble', folder({}))).rejects.toThrow(/bun run build:core-web/);
        // A server that answers every address with the app's page.
        await expect(loadBundle('base/', 'wobble', folder({ 'index.json': '<!doctype html>' }))).rejects.toThrow(/not here \(no index\.json\)/);
    });

    it('names an example it does not have', async () => {
        await expect(loadBundle('base/', 'nope', folder({ ...FILES, 'index.json': index() }))).rejects.toThrow(/no example patch 'nope'/);
    });

    it('loads an example with its layout, song and groups, and offers no unlisted one', async () => {
        const [layout, song, groups] = ['node out place x=0 y=0', 'node song song', 'group.1\ngroup.1 node lp audio.lowpass'];
        const lofi = { name: 'lofi', patch: { file: 'examples/lofi.oj', sha256: hash('node out audio.out') }, layout: { file: 'examples/lofi.oj.layout', sha256: hash(layout) }, song: { file: 'examples/lofi.oj.song', sha256: hash(song) }, groups: { file: 'examples/lofi.oj.groups', sha256: hash(groups) } };
        const wobble = { name: 'wobble', patch: { file: 'examples/wobble.oj', sha256: hash('node out audio.out') }, unlisted: true };
        const files = { ...FILES, 'examples/lofi.oj': 'node out audio.out', 'examples/lofi.oj.layout': layout, 'examples/lofi.oj.song': song, 'examples/lofi.oj.groups': groups, 'index.json': index({ examples: [lofi, wobble] }) };
        expect((await loadBundle('base/', 'lofi', folder(files))).examples).toEqual(['lofi']);
        expect(await loadExample('base/', 'lofi', folder(files))).toEqual({ name: 'lofi', patch: 'node out audio.out', layout, song, groups, blobs: [] });
        expect(await loadExample('base/', 'wobble', folder(files))).toMatchObject({ layout: '', song: '', groups: '' });
        expect(() => readIndex(index({ examples: [{ ...lofi, song: lofi.layout }] }))).toThrow(/its song is not where/);
    });

    it('loads an example with the bytes it names, each under its hash', async () => {
        const kick = 'RIFF kick';
        const examples = [
            { name: 'wobble', patch: { file: 'examples/wobble.oj', sha256: hash('node out audio.out') } },
            { name: 'sampler', patch: { file: 'examples/sampler.oj', sha256: hash('node smp audio.sampler') }, blobs: [{ file: `examples/sampler.blobs/${hash(kick)}`, sha256: hash(kick) }] },
        ];
        const files = { ...FILES, 'examples/sampler.oj': 'node smp audio.sampler', [`examples/sampler.blobs/${hash(kick)}`]: kick, 'index.json': index({ examples }) };
        const bundle = await loadBundle('base/', 'wobble', folder(files));
        expect(bundle.examples).toEqual(['wobble', 'sampler']);
        expect(bundle.blobs).toEqual([]);
        const sampler = await loadExample('base/', 'sampler', folder(files));
        expect(sampler.patch).toBe('node smp audio.sampler');
        expect(sampler.blobs.map((b) => [b.hash, new TextDecoder().decode(b.bytes)])).toEqual([[hash(kick), kick]]);
        // Stored bytes under another name, or bytes that are not the ones named, are refused.
        const misnamed = [{ ...examples[1]!, blobs: [{ file: `examples/sampler.blobs/${hash('other')}`, sha256: hash(kick) }] }];
        expect(() => readIndex(index({ examples: misnamed }))).toThrow(/not named by its hash/);
        const elsewhere = [{ ...examples[1]!, blobs: [{ file: `examples/wobble.blobs/${hash(kick)}`, sha256: hash(kick) }] }];
        expect(() => readIndex(index({ examples: elsewhere }))).toThrow(/not named by its hash/);
        await expect(loadExample('base/', 'sampler', folder({ ...files, [`examples/sampler.blobs/${hash(kick)}`]: 'not the kick' }))).rejects.toThrow(/hash differs/);
    });

    it('says which sounds ship and fetches none of them', async () => {
        const piano = hash('a grand piano');
        const sounds = [{ file: `sounds/${piano}`, sha256: piano }];
        const fetcher = folder({ ...FILES, 'index.json': index({ sounds }) });
        expect((await loadBundle('base/', 'wobble', fetcher)).sounds).toEqual([piano]);
        expect(fetcher.asked.some((url) => url.includes('sounds/'))).toBe(false);
        for (const file of [`sounds/${hash('other')}`, 'sounds/piano.ojs', `examples/x.blobs/${piano}`]) {
            expect(() => readIndex(index({ sounds: [{ file, sha256: piano }] }))).toThrow(/sounds|not named by its hash/);
        }
        expect(() => readIndex(index({ sounds: undefined }))).toThrow(/no list of sounds/);
    });

    it('runs only the engine of its own build when it was built with one', async () => {
        const files = { ...FILES, 'index.json': index() };
        await expect(loadBundle('base/', 'wobble', folder(files), hash(index()))).resolves.toBeDefined();
        await expect(loadBundle('base/', 'wobble', folder(files), hash('another build'))).rejects.toThrow(OTHER_BUILD);
        await expect(loadExample('base/', 'wobble', folder(files), hash('another build'))).rejects.toThrow(OTHER_BUILD);
    });
});

describe('PortSocket', () => {
    it('opens on the next turn, carries text both ways and tells the far end it closed', async () => {
        const channel = new MessageChannel();
        const far: unknown[] = [];
        channel.port2.onmessage = (event) => far.push(event.data);
        const socket = new PortSocket(channel.port1);
        const heard: unknown[] = [];
        let closed = 0;
        socket.onmessage = (event) => heard.push(event.data);
        socket.onclose = () => closed++;
        expect(socket.readyState).toBe(0);
        await new Promise((resolve) => (socket.onopen = resolve));
        expect(socket.readyState).toBe(1);
        socket.send('hello oj 1 w');
        channel.port2.postMessage('ok oj 1');
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(far).toEqual(['hello oj 1 w']);
        expect(heard).toEqual(['ok oj 1']);
        socket.close();
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(far).toEqual(['hello oj 1 w', null]);
        expect(closed).toBe(1);
        expect(() => socket.send('x')).toThrow();
        channel.port2.close();
    });

    it('closes when the engine behind it is gone', async () => {
        const channel = new MessageChannel();
        let end: (why: string) => void = () => {};
        const socket = new PortSocket(channel.port1, new Promise((resolve) => (end = resolve)));
        let closed = false;
        socket.onclose = () => (closed = true);
        end('gone');
        await new Promise((resolve) => setTimeout(resolve, 10));
        expect(closed).toBe(true);
        channel.port2.close();
    });
});

describe('UTF-8 without the platform', () => {
    it('round-trips text as the platform does', () => {
        for (const s of ['', 'node osc audio.saw', 'text="Grüße, 音楽 🎹"', 'a\nb']) {
            expect([...encodeUtf8Plain(s)]).toEqual([...new TextEncoder().encode(s)]);
            expect(decodeUtf8Plain(new TextEncoder().encode(s))).toBe(s);
        }
    });

    it('reads a broken sequence as U+FFFD, as the platform does', () => {
        for (const bytes of [[0xff], [0xc3], [0xe2, 0x82], [0xed, 0xa0, 0x80], [0x61, 0x80, 0x62]]) {
            const b = Uint8Array.from(bytes);
            expect(decodeUtf8Plain(b)).toBe(new TextDecoder().decode(b));
        }
    });

    it('drops a byte order mark at the start only, as the platform does', () => {
        for (const bytes of [[0xef, 0xbb, 0xbf, 0x61], [0x61, 0xef, 0xbb, 0xbf], [0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf]]) {
            const b = Uint8Array.from(bytes);
            expect(decodeUtf8Plain(b)).toBe(new TextDecoder().decode(b));
        }
    });
});
