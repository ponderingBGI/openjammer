/**
 * The sounds that ship with Openjammer, for a page: the bytes its instruments
 * name, listed in the engine's index and fetched from the page's own origin
 * once a patch needs one, never at the start (each is megabytes). A sound
 * fetched is kept in a cache of the browser's under its hash, so another
 * project, a reload or a page with no network has it at once. It is never
 * written into a project: the project names an instrument, and the
 * instrument its sound.
 *
 * Bytes from either place are given out only when they are the ones their
 * hash names.
 */

import { pageFetcher, type Fetcher } from './webAssets';
import type { SoundComing } from './soundsComing';

/** The browser's cache the sounds are kept in. It is not the service worker's: a page without one keeps them too. */
const CACHE = 'openjammer-sounds';

/** A sound that could not be fetched is tried again this long after, and as soon as the browser says it is online. */
export const RETRY_MS = 30_000;

/** The parts of a browser's `Cache` used here. */
export type SoundCache = Pick<Cache, 'match' | 'put' | 'delete' | 'keys'>;

/** The browser's cache, or null where the page may keep nothing. */
async function openCache(): Promise<SoundCache | null> {
    try {
        return await caches.open(CACHE);
    } catch {
        return null;
    }
}

export class ShippedSounds {
    private readonly base: string;
    private readonly hashes: ReadonlySet<string>;
    /** Called when what is said of a sound changes; null once it is here. */
    private readonly said: (hash: string, coming: SoundComing | null) => void;
    private readonly fetcher: Fetcher;
    private readonly cache: Promise<SoundCache | null>;
    /** The downloads under way: whoever asks for the same sound shares one. */
    private readonly fetching = new Map<string, Promise<ArrayBuffer | null>>();
    /** The sounds {@link bring} fetches, each with the timer of its next try. */
    private readonly bringing = new Map<string, { here: (bytes: Uint8Array) => void; timer?: ReturnType<typeof setTimeout> }>();
    private readonly online = () => {
        for (const [hash, { timer }] of this.bringing) if (timer !== undefined) this.attempt(hash);
    };

    /**
     * @param base the folder of the engine's files on this page's origin, ending in `/`
     * @param hashes the sounds its index lists
     */
    constructor(base: string, hashes: readonly string[], said: (hash: string, coming: SoundComing | null) => void = () => {}, fetcher: Fetcher = pageFetcher(), cache: Promise<SoundCache | null> = openCache()) {
        this.base = base;
        this.hashes = new Set(hashes);
        this.said = said;
        this.fetcher = fetcher;
        this.cache = cache;
        window.addEventListener('online', this.online);
        // A sound this build no longer ships is let go.
        void this.tidy().catch(() => undefined);
    }

    /** Whether a hash names a sound that ships with Openjammer. */
    has(hash: string): boolean {
        return this.hashes.has(hash);
    }

    /** A sound's bytes when this browser keeps them already: nothing is fetched. */
    async kept(hash: string): Promise<Uint8Array<ArrayBuffer> | null> {
        if (!this.has(hash)) return null;
        const cache = await this.cache;
        const found = await cache?.match(this.url(hash)).catch(() => undefined);
        const bytes = await found?.arrayBuffer().catch(() => null);
        if (!bytes) return null;
        if ((await this.fetcher.sha256(bytes)) === hash) return new Uint8Array(bytes);
        await cache!.delete(this.url(hash)).catch(() => false);
        return null;
    }

    /** A sound's bytes, kept here or fetched now; null when it is not one of these or cannot be fetched. */
    async bytes(hash: string): Promise<Uint8Array<ArrayBuffer> | null> {
        const kept = await this.kept(hash);
        if (kept || !this.has(hash)) return kept;
        let under = this.fetching.get(hash);
        if (!under) {
            under = this.download(hash).finally(() => this.fetching.delete(hash));
            this.fetching.set(hash, under);
        }
        const bytes = await under;
        // Each who asked may hand its bytes over to a worker: a copy for each.
        return bytes && new Uint8Array(bytes.slice(0));
    }

    /** Fetch a sound for the patch that plays, and try again until it is here. One already on its way is not asked for twice. */
    bring(hash: string, here: (bytes: Uint8Array) => void): void {
        if (!this.has(hash) || this.bringing.has(hash)) return;
        this.bringing.set(hash, { here });
        this.attempt(hash);
    }

    close(): void {
        window.removeEventListener('online', this.online);
        for (const { timer } of this.bringing.values()) clearTimeout(timer);
        this.bringing.clear();
    }

    private attempt(hash: string): void {
        const wanted = this.bringing.get(hash);
        if (!wanted) return;
        clearTimeout(wanted.timer);
        wanted.timer = undefined;
        this.said(hash, 'loading');
        void this.bytes(hash).then((bytes) => {
            if (this.bringing.get(hash) !== wanted) return;
            if (!bytes) {
                this.said(hash, 'failed');
                wanted.timer = setTimeout(() => this.attempt(hash), RETRY_MS);
                return;
            }
            this.bringing.delete(hash);
            wanted.here(bytes);
            this.said(hash, null);
        });
    }

    private url(hash: string): string {
        return `${this.base}sounds/${hash}`;
    }

    private async download(hash: string): Promise<ArrayBuffer | null> {
        try {
            const bytes = await this.fetcher.get(this.url(hash));
            if ((await this.fetcher.sha256(bytes)) !== hash) throw new Error('its bytes are not the ones its name says');
            // A browser that keeps nothing (storage refused or full) fetches it again next time.
            void this.cache.then((cache) => cache?.put(this.url(hash), new Response(bytes))).catch(() => undefined);
            return bytes;
        } catch (error) {
            console.warn(`[core] a sound could not be fetched, and is tried again: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    private async tidy(): Promise<void> {
        const cache = await this.cache;
        for (const { url } of (await cache?.keys()) ?? []) if (!this.has(url.slice(url.lastIndexOf('/') + 1))) await cache!.delete(url);
    }
}
