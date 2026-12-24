/**
 * The files the engine in a page runs, fetched from the page's own origin
 * and checked: `public/core-web/`, staged by `bun run build:core-web`
 * (`scripts/build-core-web.ts`). Its `index.json` lists each file with the
 * SHA-256 of its bytes; a file whose bytes are not those is refused, and
 * nothing is fetched that the index does not list.
 *
 * Nothing a patch says chooses what is fetched: the files are the index's,
 * and each name in it must be one of the few shapes below (`oj_web.wasm`,
 * `addons.json`, `kinds/<id>.oj|.wasm|.patch.oj`, `examples/<name>.oj` with its `.layout` and `.song`, `sounds/<hash>`), resolved under the
 * one folder on the page's own origin, with redirects refused.
 */

import { isAddon, type Addon } from '../protocol';
import type { ModuleSize, WebKind } from './webEngine';

/** A file the index lists: its path under the folder and the hash of its bytes. */
interface Listed {
    file: string;
    sha256: string;
}

/** What `index.json` says. */
interface WebIndex {
    version: 1;
    engine: Listed;
    addons: Listed;
    kinds: Array<{ id: string; manifest: Listed; inside?: Listed; module?: Listed & ModuleSize }>;
    /** `unlisted`: there for the tests, offered to nobody. */
    examples: Array<{ name: string; patch: Listed; layout?: Listed; song?: Listed; blobs?: Listed[]; unlisted?: boolean }>;
    /** The sounds the shipped instruments name: fetched once a patch needs one (`shippedSounds.ts`). */
    sounds: Listed[];
}

/** An example a project can start from: its patch, where its cards are, its song and the bytes it names, checked. */
export interface WebExample {
    name: string;
    patch: string;
    layout: string;
    song: string;
    blobs: Array<{ hash: string; bytes: Uint8Array }>;
}

/** Everything the engine needs to start: its module, the kinds and a patch. */
export interface WebBundle {
    engine: ArrayBuffer;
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
const SHAPE = /^(oj_web\.wasm|addons\.json|kinds\/[a-z0-9][a-z0-9._-]*\.(oj|wasm|patch\.oj)|examples\/[a-z0-9][a-z0-9_-]*\.oj(\.layout|\.song)?|examples\/[a-z0-9][a-z0-9_-]*\.blobs\/[0-9a-f]{64}|sounds\/[0-9a-f]{64})$/;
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
            const answer = await fetch(url, { credentials: 'same-origin', redirect: 'error', cache: 'no-cache' });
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
    if (index?.version !== 1) throw new Error('the engine’s index is not one this page reads (version 1)');
    listed(index.engine, 'engine');
    if (index.engine.file !== 'oj_web.wasm') throw new Error('the engine’s index names another file as the engine');
    if (listed(index.addons, 'addons').file !== 'addons.json') throw new Error('the engine’s index names another file as the add-ons');
    if (!Array.isArray(index.kinds) || !Array.isArray(index.examples)) throw new Error('the engine’s index has no lists of kinds and examples');
    for (const kind of index.kinds) {
        if (typeof kind.id !== 'string' || !KIND_ID.test(kind.id)) throw new Error(`the engine's index names a kind badly: ${String(kind.id)}`);
        if (listed(kind.manifest, kind.id).file !== `kinds/${kind.id}.oj`) throw new Error(`${kind.id}: its manifest is not where a kind's is`);
        if (kind.inside && listed(kind.inside, kind.id).file !== `kinds/${kind.id}.patch.oj`) throw new Error(`${kind.id}: its patch is not where a kind's is`);
        if (kind.module && listed(kind.module, kind.id).file !== `kinds/${kind.id}.wasm`) throw new Error(`${kind.id}: its module is not where a kind's is`);
        if (kind.module && ![kind.module.memory, kind.module.state].every((bytes) => Number.isSafeInteger(bytes) && bytes >= 0)) throw new Error(`${kind.id}: its module's size is not said`);
    }
    for (const example of index.examples) {
        if (typeof example.name !== 'string' || !EXAMPLE.test(example.name)) throw new Error(`the engine's index names an example badly: ${String(example.name)}`);
        if (listed(example.patch, example.name).file !== `examples/${example.name}.oj`) throw new Error(`${example.name}: its patch is not where an example's is`);
        for (const beside of ['layout', 'song'] as const) {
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

function readAddons(text: string): Addon[] {
    const addons: unknown = JSON.parse(text);
    if (!Array.isArray(addons) || !addons.every(isAddon)) throw new Error('addons.json does not list add-ons this page reads');
    return addons;
}

async function exampleOf(base: string, fetcher: Fetcher, index: WebIndex, name: string): Promise<WebExample> {
    const chosen = index.examples.find((e) => e.name === name);
    if (!chosen) throw new Error(`the engine for this page has no example patch '${name}'`);
    const text = (file: Listed | undefined) => (file ? checked(base, fetcher, file).then(decode) : Promise.resolve(''));
    const [patch, layout, song, blobs] = await Promise.all([
        text(chosen.patch),
        text(chosen.layout),
        text(chosen.song),
        Promise.all((chosen.blobs ?? []).map(async (blob) => ({ hash: blob.sha256, bytes: new Uint8Array(await checked(base, fetcher, blob)) }))),
    ]);
    return { name, patch, layout, song, blobs };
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
        Promise.all(
            index.kinds.map(async (kind): Promise<WebKind> => {
                const [manifest, inside, module] = await Promise.all([
                    checked(base, fetcher, kind.manifest).then(decode),
                    kind.inside ? checked(base, fetcher, kind.inside).then(decode) : Promise.resolve(undefined),
                    kind.module ? checked(base, fetcher, kind.module) : Promise.resolve(undefined),
                ]);
                const outside = reachesOutside(manifest);
                if (outside) throw new Error(`${kind.id}: ${outside}, and a page runs no such kind`);
                return { id: kind.id, manifest, ...(inside !== undefined ? { inside } : {}), ...(module && kind.module ? { module, size: { memory: kind.module.memory, state: kind.module.state } } : {}) };
            }),
        ),
    ]);
    return { engine, addons, kinds, patch: chosen.patch, example, blobs: chosen.blobs, examples: index.examples.filter((e) => !e.unlisted).map((e) => e.name), sounds: index.sounds.map((sound) => sound.sha256) };
}

/** One example, to start a new project from: its patch and its bytes, checked like the rest. */
export async function loadExample(base: string, name: string, fetcher: Fetcher = pageFetcher(), pin: string | null = null): Promise<WebExample> {
    return exampleOf(base, fetcher, await fetchIndex(base, fetcher, pin), name);
}
