/**
 * What the page fetches for its engine, and what it refuses: only files its
 * index lists, in the shapes they may have, with the bytes the index names.
 * And the channel `CoreSession` talks over, and the UTF-8 a worklet needs.
 */

import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PortSocket } from '../portSocket';
import { decodeUtf8Plain, encodeUtf8Plain } from '../utf8';
import { loadBundle, readIndex, type Fetcher } from '../webAssets';

const text = (s: string) => new TextEncoder().encode(s).buffer as ArrayBuffer;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

/** A folder of files by name, as a fetcher that records what was asked. */
function folder(files: Record<string, string>): Fetcher & { asked: string[] } {
    const asked: string[] = [];
    return {
        asked,
        async get(url) {
            asked.push(url);
            const name = url.replace(/^base\//, '');
            if (!(name in files)) throw new Error(`${url}: 404`);
            return text(files[name]!);
        },
        async sha256(bytes) {
            return createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
        },
    };
}

function index(over: Record<string, unknown> = {}) {
    return JSON.stringify({
        version: 1,
        engine: { file: 'oj_web.wasm', sha256: hash('engine') },
        kinds: [{ id: 'audio.saw', manifest: { file: 'kinds/audio.saw.oj', sha256: hash('kind audio.saw') }, module: { file: 'kinds/audio.saw.wasm', sha256: hash('saw') } }],
        examples: [{ name: 'wobble', patch: { file: 'examples/wobble.oj', sha256: hash('node out audio.out') } }],
        ...over,
    });
}

const FILES = {
    'oj_web.wasm': 'engine',
    'kinds/audio.saw.oj': 'kind audio.saw',
    'kinds/audio.saw.wasm': 'saw',
    'examples/wobble.oj': 'node out audio.out',
};

describe('the engine’s files', () => {
    it('loads what the index lists when every hash is right', async () => {
        const fetcher = folder({ ...FILES, 'index.json': index() });
        const bundle = await loadBundle('base/', 'wobble', fetcher);
        expect(bundle.patch).toBe('node out audio.out');
        expect(bundle.kinds.map((k) => [k.id, k.manifest])).toEqual([['audio.saw', 'kind audio.saw']]);
        expect(fetcher.asked.every((url) => url.startsWith('base/'))).toBe(true);
    });

    it('refuses a file whose bytes are not the ones listed', async () => {
        const fetcher = folder({ ...FILES, 'kinds/audio.saw.wasm': 'something else', 'index.json': index() });
        await expect(loadBundle('base/', 'wobble', fetcher)).rejects.toThrow(/kinds\/audio\.saw\.wasm is not the file/);
    });

    it('refuses an index that would fetch from anywhere but its own folder', () => {
        for (const file of ['../secret', 'https://example.com/x.wasm', '/etc/passwd', 'kinds/a/../../x.oj', 'kinds/x.js', 'examples/x.wasm']) {
            expect(() => readIndex(index({ examples: [{ name: 'x', patch: { file, sha256: hash('x') } }] }))).toThrow();
        }
        expect(() => readIndex(index({ engine: { file: 'kinds/audio.saw.wasm', sha256: hash('x') } }))).toThrow(/another file as the engine/);
        expect(() => readIndex(index({ kinds: [{ id: 'audio.saw', manifest: { file: 'kinds/audio.sine.oj', sha256: hash('x') } }] }))).toThrow(/not where a kind's is/);
        expect(() => readIndex(index({ kinds: [{ id: '../x', manifest: { file: 'kinds/x.oj', sha256: hash('x') } }] }))).toThrow(/names a kind badly/);
        expect(() => readIndex(index({ version: 2 }))).toThrow(/version 1/);
    });

    it('says how to stage the engine when it is not there', async () => {
        await expect(loadBundle('base/', 'wobble', folder({}))).rejects.toThrow(/bun run build:core-web/);
        // A server that answers every address with the app's page.
        await expect(loadBundle('base/', 'wobble', folder({ 'index.json': '<!doctype html>' }))).rejects.toThrow(/not here \(no index\.json\)/);
    });

    it('names an example it does not have', async () => {
        await expect(loadBundle('base/', 'nope', folder({ ...FILES, 'index.json': index() }))).rejects.toThrow(/no example patch 'nope'/);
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
});
