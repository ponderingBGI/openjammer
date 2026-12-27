/**
 * The files the engine in a page runs, fetched from the page's own origin
 * and checked: `public/core-web/`, staged by `bun run build:core-web`
 * (`scripts/build-core-web.ts`). Its `index.json` lists each file with the
 * SHA-256 of its bytes; a file whose bytes are not those is refused, and
 * nothing is fetched that the index does not list.
 *
 * Nothing a patch says chooses what is fetched: the files are the index's,
 * and each name in it must be one of the few shapes below (`oj_web.wasm`,
 * `oj_web_files.wasm`, `addons.json`, `kinds.pack`, `examples/<name>.oj` with its `.layout`, `.song` and `.groups`, `sounds/<hash>`), resolved under the
 * one folder on the page's own origin, with redirects refused.
 *
 * The kinds are one file: a page needs them all to start, and some 200 files
 * keep it waiting longer than one of the same size. `kinds.pack` is their bytes one
 * after another, in the order and lengths the index says, compressed (gzip).
 */

import { isAddon, type Addon } from '../protocol';
import type { SoundFilesModule } from './soundFiles';
import { askedEarly } from './startFiles';
import type { ModuleSize, WebKind } from './webEngine';

/** A file the index lists: its path under the folder and the hash of its bytes. */
interface Listed {
    file: string;
    sha256: string;
}

/** How many bytes of the pack are a kind's manifest, its patch if it is made of one, and its module, in that order. */
interface PackedKind {
    id: string;
    manifest: number;
    inside?: number;
    module?: ModuleSize & { bytes: number };
}

/** What `index.json` says. */
interface WebIndex {
    version: 2;
    engine: Listed;
    /** What reads sound files (`soundFiles.ts`): not needed to start. */
    files: Listed;
    addons: Listed;
    kinds: Listed & { parts: PackedKind[] };
    /** `unlisted`: there for the tests, offered to nobody. */
    examples: Array<{ name: string; patch: Listed; layout?: Listed; song?: Listed; groups?: Listed; blobs?: Listed[]; unlisted?: boolean }>;
    /** The sounds the shipped instruments name: fetched once a patch needs one (`shippedSounds.ts`). */
    sounds: Listed[];
}

/** An example a project can start from: its patch, where its cards are, its song, its groups (`own` lines without the word) and the bytes it names, checked. */
export interface WebExample {
    name: string;
    patch: string;
    layout: string;
    song: string;
    groups: string;
    blobs: Array<{ hash: string; bytes: Uint8Array }>;
}

/** Everything the engine needs to start: its module, the kinds and a patch. */
export interface WebBundle {
    engine: ArrayBuffer;
    /** Brings what reads sound files, fetched when it is first asked for. */
    files: SoundFilesModule;
    /** The add-ons, `on` as on a first run. */
    addons: Addon[];
    kinds: WebKind[];
    patch: string;
    example: string;
    /** The bytes the example names. */
    blobs: Array<{ hash: string; bytes: Uint8Array }>;
    /** Every example a person is offered to start a project from. */
    examples: string[];
    /** The hashes of the sounds that ship with Openjammer: none is fetched here. */
    sounds: string[];
}

/** The shapes a listed file may have: nothing outside the folder, no other kind of file. */
const SHAPE = /^(oj_web(_files)?\.wasm|addons\.json|kinds\.pack|examples\/[a-z0-9][a-z0-9_-]*\.oj(\.layout|\.song|\.groups)?|examples\/[a-z0-9][a-z0-9_-]*\.blobs\/[0-9a-f]{64}|sounds\/[0-9a-f]{64})$/;
const EXAMPLE = /^[a-z0-9][a-z0-9_-]*$/;
const HASH = /^[0-9a-f]{64}$/;
const KIND_ID = /^[a-z0-9][a-z0-9._-]*$/;

/** How the files are fetched and hashed: the page's own, or a test's. */
export interface Fetcher {
    get(url: string): Promise<ArrayBuffer>;
    sha256(bytes: ArrayBuffer): Promise<string>;
}

/** The page's fetch, same origin and no redirects, and its `crypto.subtle`. */
export function pageFetcher(): Fetcher {
    return {
        async get(url) {
            const answer = await askedEarly(url);
            if (!answer.ok) throw new Error(`${url}: ${answer.status} ${answer.statusText}`);
            return answer.arrayBuffer();
        },
        async sha256(bytes) {
            if (!globalThis.crypto?.subtle) throw new Error('this page cannot check the engine’s files: it needs a secure context (https or localhost)');
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
        },
    };
}

/** Read an index, refusing anything that is not in one of the shapes it may have. */
export function readIndex(text: string): WebIndex {
    const index = JSON.parse(text) as WebIndex;
    const listed = (what: Listed | undefined, where: string): Listed => {
        if (!what || typeof what.file !== 'string' || !SHAPE.test(what.file) || typeof what.sha256 !== 'string' || !HASH.test(what.sha256)) {
            throw new Error(`the engine's index lists something that is not one of its files: ${where}`);
        }
        return what;
    };
    if (index?.version !== 2) throw new Error('the engine’s index is not one this page reads (version 2)');
    listed(index.engine, 'engine');
    if (index.engine.file !== 'oj_web.wasm') throw new Error('the engine’s index names another file as the engine');
    if (listed(index.files, 'files').file !== 'oj_web_files.wasm') throw new Error('the engine’s index names another file as what reads sound files');
    if (listed(index.addons, 'addons').file !== 'addons.json') throw new Error('the engine’s index names another file as the add-ons');
    if (!Array.isArray(index.kinds?.parts) || !Array.isArray(index.examples)) throw new Error('the engine’s index has no lists of kinds and examples');
    if (listed(index.kinds, 'kinds').file !== 'kinds.pack') throw new Error('the engine’s index names another file as the kinds');
    const isSize = (bytes: unknown) => Number.isSafeInteger(bytes) && (bytes as number) >= 0;
    for (const { id, manifest, inside, module } of index.kinds.parts) {
        if (typeof id !== 'string' || !KIND_ID.test(id)) throw new Error(`the engine's index names a kind badly: ${String(id)}`);
        if (!isSize(manifest) || (inside !== undefined && !isSize(inside))) throw new Error(`${id}: how long its texts are is not said`);
        if (module && ![module.bytes, module.memory, module.state].every(isSize)) throw new Error(`${id}: its module's size is not said`);
    }
    for (const example of index.examples) {
        if (typeof example.name !== 'string' || !EXAMPLE.test(example.name)) throw new Error(`the engine's index names an example badly: ${String(example.name)}`);
        if (listed(example.patch, example.name).file !== `examples/${example.name}.oj`) throw new Error(`${example.name}: its patch is not where an example's is`);
        for (const beside of ['layout', 'song', 'groups'] as const) {
            if (example[beside] && listed(example[beside], example.name).file !== `examples/${example.name}.oj.${beside}`) throw new Error(`${example.name}: its ${beside} is not where an example's is`);
        }
        for (const blob of example.blobs ?? []) {
            // A stored file is named by the hash of its bytes, and is where its example's are.
            if (listed(blob, example.name).file !== `examples/${example.name}.blobs/${blob.sha256}`) throw new Error(`${example.name}: a stored file is not named by its hash`);
        }
    }
    if (!Array.isArray(index.sounds)) throw new Error('the engine’s index has no list of sounds');
    for (const sound of index.sounds) {
        if (listed(sound, 'sounds').file !== `sounds/${sound.sha256}`) throw new Error('the engine’s index lists a sound that is not named by its hash');
    }
    return index;
}

/**
 * Why a kind may not run in a page, or null when it may: it names a program
 * to run beside the engine (`worker`), or asks to reach outside itself
 * (`needs`, such as `needs net`). Those kinds stay out of the page: the
 * staging leaves them out, `bun run check:core-web` refuses a folder that
 * holds one, and the page refuses an index that lists one.
 */
export function reachesOutside(manifest: string): string | null {
    for (const line of manifest.split('\n')) {
        // Rust's whitespace (which the manifest's reader splits on) is `\s` and U+0085.
        const words = line.split(/[\s\u0085]+/).filter(Boolean);
        if (words[0] === 'worker') return 'it runs a worker program';
        if (words[0] === 'needs') return `it needs ${words.slice(1).join(' ') || 'something outside itself'}`;
    }
    return null;
}

/** Why a page will not run an engine of another build than its own. */
export const OTHER_BUILD = 'this page and the engine it found are of different builds: reload the page';

/**
 * Fetch and check the index. With `pin` (the hash of the index the page was
 * built with), an index of another build is refused: a page never runs an
 * engine that was not built with it.
 */
async function fetchIndex(base: string, fetcher: Fetcher, pin: string | null): Promise<WebIndex> {
    const missing = (why: string) => new Error(`the engine for this page is not here (${why}): stage it with bun run build:core-web`);
    let bytes: ArrayBuffer;
    try {
        bytes = await fetcher.get(`${base}index.json`);
    } catch (error) {
        throw missing(error instanceof Error ? error.message : String(error));
    }
    const text = new TextDecoder().decode(bytes);
    // A server that answers every address with the app's page has no index to give.
    if (!text.trimStart().startsWith('{')) throw missing('no index.json');
    if (pin && (await fetcher.sha256(bytes)) !== pin) throw new Error(OTHER_BUILD);
    return readIndex(text);
}

/** A listed file's bytes, refused when they are not the ones listed. */
async function checked(base: string, fetcher: Fetcher, listed: Listed): Promise<ArrayBuffer> {
    const bytes = await fetcher.get(`${base}${listed.file}`);
    const hash = await fetcher.sha256(bytes);
    if (hash !== listed.sha256) throw new Error(`${listed.file} is not the file the engine’s index lists (its hash differs): it was not loaded`);
    return bytes;
}

const decode = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);

/** The kinds out of their pack (`kinds.pack`), each part as long as the index says, and nothing left over. */
export async function unpackKinds(pack: ArrayBuffer, parts: readonly PackedKind[]): Promise<WebKind[]> {
    const bytes = await new Response(new Response(pack).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    let at = 0;
    const next = (length: number) => bytes.slice(at, (at += length));
    const kinds = parts.map(({ id, manifest, inside, module }): WebKind => {
        const text = decode(next(manifest));
        const outside = reachesOutside(text);
        if (outside) throw new Error(`${id}: ${outside}, and a page runs no such kind`);
        return {
            id,
            manifest: text,
            ...(inside !== undefined ? { inside: decode(next(inside)) } : {}),
            ...(module ? { module: next(module.bytes), size: { memory: module.memory, state: module.state } } : {}),
        };
    });
    if (at !== bytes.byteLength) throw new Error('the engine’s kinds are not as long as its index says');
    return kinds;
}

function readAddons(text: string): Addon[] {
    const addons: unknown = JSON.parse(text);
    if (!Array.isArray(addons) || !addons.every(isAddon)) throw new Error('addons.json does not list add-ons this page reads');
    return addons;
}

async function exampleOf(base: string, fetcher: Fetcher, index: WebIndex, name: string): Promise<WebExample> {
    const chosen = index.examples.find((e) => e.name === name);
    if (!chosen) throw new Error(`the engine for this page has no example patch '${name}'`);
    const text = (file: Listed | undefined) => (file ? checked(base, fetcher, file).then(decode) : Promise.resolve(''));
    const [patch, layout, song, groups, blobs] = await Promise.all([
        text(chosen.patch),
        text(chosen.layout),
        text(chosen.song),
        text(chosen.groups),
        Promise.all((chosen.blobs ?? []).map(async (blob) => ({ hash: blob.sha256, bytes: new Uint8Array(await checked(base, fetcher, blob)) }))),
    ]);
    return { name, patch, layout, song, groups, blobs };
}

/**
 * Fetch and check everything the engine needs, with `example` as the patch.
 * `base` is the folder's address on the page's origin, ending in `/`; `pin`
 * the hash of the index this page was built with, when it was.
 */
export async function loadBundle(base: string, example: string, fetcher: Fetcher = pageFetcher(), pin: string | null = null): Promise<WebBundle> {
    const index = await fetchIndex(base, fetcher, pin);
    const [engine, addons, chosen, kinds] = await Promise.all([
        checked(base, fetcher, index.engine),
        checked(base, fetcher, index.addons).then(decode).then(readAddons),
        exampleOf(base, fetcher, index, example),
        checked(base, fetcher, index.kinds).then((pack) => unpackKinds(pack, index.kinds.parts)),
    ]);
    return { engine, files: once(() => checked(base, fetcher, index.files)), addons, kinds, patch: chosen.patch, example, blobs: chosen.blobs, examples: index.examples.filter((e) => !e.unlisted).map((e) => e.name), sounds: index.sounds.map((sound) => sound.sha256) };
}

/** What `get` brings, kept for the next who asks; asked again after a failure. */
function once<T>(get: () => Promise<T>): () => Promise<T> {
    let kept: Promise<T> | null = null;
    return () =>
        (kept ??= get().catch((error: unknown) => {
            kept = null;
            throw error;
        }));
}

/** One example, to start a new project from: its patch and its bytes, checked like the rest. */
export async function loadExample(base: string, name: string, fetcher: Fetcher = pageFetcher(), pin: string | null = null): Promise<WebExample> {
    return exampleOf(base, fetcher, await fetchIndex(base, fetcher, pin), name);
}
