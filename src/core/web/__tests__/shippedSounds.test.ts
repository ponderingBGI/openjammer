/**
 * The sounds that ship with Openjammer, for a page: fetched when the patch
 * wants one, checked, kept in the browser for the next project and for a page
 * with no network, tried again until they are here.
 */

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RETRY_MS, ShippedSounds, type SoundCache } from '../shippedSounds';
import { soundComing } from '../soundsComing';

const PIANO = new TextEncoder().encode('a grand piano');
const hashOf = (bytes: Uint8Array | ArrayBuffer) => createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
const HASH = hashOf(PIANO);
const OLD = 'e'.repeat(64);

/** A browser's cache in memory. */
function cache(start: Record<string, Uint8Array<ArrayBuffer>> = {}): SoundCache & { held: Map<string, Uint8Array<ArrayBuffer>> } {
    const held = new Map(Object.entries(start).map(([hash, bytes]) => [`https://page/core-web/sounds/${hash}`, bytes]));
    return {
        held,
        match: async (url) => (held.has(url as string) ? new Response(held.get(url as string)) : undefined),
        put: async (url, answer) => void held.set(url as string, new Uint8Array(await answer.arrayBuffer())),
        delete: async (url) => held.delete(url as string),
        keys: async () => [...held.keys()].map((url) => new Request(url)),
    };
}

const made: ShippedSounds[] = [];
afterEach(() => {
    for (const sounds of made.splice(0)) sounds.close();
    vi.useRealTimers();
    vi.restoreAllMocks();
});

/** The page's sounds with a server that answers with what `serve` says, or fails when that is null. */
function page(serve: () => Uint8Array | null, store: SoundCache | null = cache()) {
    const asked: string[] = [];
    const said: Array<string | null> = [];
    const fetcher = {
        async get(url: string) {
            asked.push(url);
            const bytes = serve();
            if (!bytes) throw new Error('503');
            return bytes.slice().buffer as ArrayBuffer;
        },
        sha256: async (bytes: ArrayBuffer) => hashOf(bytes),
    };
    const sounds = new ShippedSounds('https://page/core-web/', [HASH], (_, coming) => said.push(coming), fetcher, Promise.resolve(store));
    made.push(sounds);
    return { sounds, asked, said };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('ShippedSounds', () => {
    it('fetches nothing until a sound is wanted, then once, and keeps it for the next page', async () => {
        const store = cache();
        const { sounds, asked, said } = page(() => PIANO, store);
        await settle();
        expect(asked).toEqual([]);
        expect(await sounds.kept(HASH)).toBeNull();
        const came: Uint8Array[] = [];
        // The engine says again at the next edit that it lacks it.
        sounds.bring(HASH, (bytes) => came.push(bytes));
        sounds.bring(HASH, (bytes) => came.push(bytes));
        // A render that starts meanwhile shares the download, and has bytes of its own.
        const render = await sounds.bytes(HASH);
        await settle();
        expect(came).toEqual([PIANO]);
        expect(render).toEqual(PIANO);
        expect(render!.buffer).not.toBe(came[0]!.buffer);
        expect(asked).toEqual([`https://page/core-web/sounds/${HASH}`]);
        expect(said).toEqual(['loading', null]);
        // Another project, or a reload with no network.
        const next = page(() => null, store);
        expect(await next.sounds.kept(HASH)).toEqual(PIANO);
        expect(await next.sounds.bytes(HASH)).toEqual(PIANO);
        expect(next.asked).toEqual([]);
    });

    it('knows only the sounds of its index', async () => {
        const { sounds, asked, said } = page(() => PIANO);
        sounds.bring(OLD, () => expect.unreachable());
        expect(sounds.has(OLD)).toBe(false);
        expect(await sounds.bytes(OLD)).toBeNull();
        expect([asked, said]).toEqual([[], []]);
    });

    it('gives out no bytes but the ones the hash names, from the server or from the cache', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        const damaged = cache({ [HASH]: new Uint8Array([1, 2]) });
        const { sounds, asked } = page(() => new Uint8Array([3]), damaged);
        expect(await sounds.bytes(HASH)).toBeNull();
        expect(asked).toHaveLength(1);
        expect(damaged.held.size).toBe(0);
    });

    it('tries again when the browser is online, and by itself after a while', async () => {
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        let up = false;
        const { sounds, asked, said } = page(() => (up ? PIANO : null));
        const came: Uint8Array[] = [];
        sounds.bring(HASH, (bytes) => came.push(bytes));
        await settle();
        expect(said).toEqual(['loading', 'failed']);
        window.dispatchEvent(new Event('online'));
        await settle();
        expect(said).toEqual(['loading', 'failed', 'loading', 'failed']);
        expect(asked).toHaveLength(2);
        up = true;
        window.dispatchEvent(new Event('online'));
        await settle();
        expect(came).toEqual([PIANO]);
        expect(said.at(-1)).toBeNull();
        // Here, it is not asked for again.
        window.dispatchEvent(new Event('online'));
        await settle();
        expect(asked).toHaveLength(3);
        expect(RETRY_MS).toBeLessThanOrEqual(60_000);
    });

    it('works where the browser keeps nothing, and lets go of a sound that is no longer shipped', async () => {
        const { sounds } = page(() => PIANO, null);
        expect(await sounds.kept(HASH)).toBeNull();
        expect(await sounds.bytes(HASH)).toEqual(PIANO);
        const store = cache({ [OLD]: PIANO, [HASH]: PIANO });
        page(() => null, store);
        await settle();
        expect([...store.held.keys()]).toEqual([`https://page/core-web/sounds/${HASH}`]);
    });
});

describe('soundComing', () => {
    it('says what an instrument waits for: its kind’s sounds and those its own inputs name', () => {
        const state = { coming: { a: 'loading', b: 'failed' }, ofKind: { 'instrument.piano': ['a'], 'instrument.organ': ['a', 'b'] } } as const;
        expect(soundComing(state, 'instrument.piano')).toBe('loading');
        expect(soundComing(state, 'instrument.organ')).toBe('failed');
        expect(soundComing(state, 'audio.sample')).toBeNull();
        expect(soundComing(state, 'audio.sample', ['a'])).toBe('loading');
        expect(soundComing({ ...state, coming: {} }, 'instrument.piano')).toBeNull();
    });
});
