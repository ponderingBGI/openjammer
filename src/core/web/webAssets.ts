/**
 * The files the engine in a page runs, fetched from the page's own origin
 * and checked: `public/core-web/`, staged by `bun run build:core-web`
 * (`scripts/build-core-web.ts`). Its `index.json` lists each file with the
 * SHA-256 of its bytes; a file whose bytes are not those is refused, and
 * nothing is fetched that the index does not list.
 *
 * Nothing a patch says chooses what is fetched: the files are the index's,
 * and each name in it must be one of the few shapes below (`oj_web.wasm`,
 * `kinds/<id>.oj|.wasm|.patch.oj`, `examples/<name>.oj`), resolved under the
 * one folder on the page's own origin, with redirects refused.
 */

import type { WebKind } from './webEngine';

/** A file the index lists: its path under the folder and the hash of its bytes. */
export interface Listed {
    file: string;
    sha256: string;
}

/** What `index.json` says. */
export interface WebIndex {
    version: 1;
    engine: Listed;
    kinds: Array<{ id: string; manifest: Listed; inside?: Listed; module?: Listed }>;
    examples: Array<{ name: string; patch: Listed }>;
}

/** Everything the engine needs to start: its module, the kinds and a patch. */
export interface WebBundle {
    engine: ArrayBuffer;
    kinds: WebKind[];
    patch: string;
    example: string;
}

/** The shapes a listed file may have: nothing outside the folder, no other kind of file. */
const SHAPE = /^(oj_web\.wasm|kinds\/[a-z0-9][a-z0-9._-]*\.(oj|wasm|patch\.oj)|examples\/[a-z0-9][a-z0-9_-]*\.oj)$/;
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
    for (const kind of index.kinds ?? []) {
        if (typeof kind.id !== 'string' || !KIND_ID.test(kind.id)) throw new Error(`the engine's index names a kind badly: ${String(kind.id)}`);
        if (listed(kind.manifest, kind.id).file !== `kinds/${kind.id}.oj`) throw new Error(`${kind.id}: its manifest is not where a kind's is`);
        if (kind.inside && listed(kind.inside, kind.id).file !== `kinds/${kind.id}.patch.oj`) throw new Error(`${kind.id}: its patch is not where a kind's is`);
        if (kind.module && listed(kind.module, kind.id).file !== `kinds/${kind.id}.wasm`) throw new Error(`${kind.id}: its module is not where a kind's is`);
    }
    for (const example of index.examples ?? []) listed(example.patch, example.name);
    return index;
}

/**
 * Fetch and check everything the engine needs, with `example` as the patch.
 * `base` is the folder's address on the page's origin, ending in `/`.
 */
export async function loadBundle(base: string, example: string, fetcher: Fetcher = pageFetcher()): Promise<WebBundle> {
    const decode = (bytes: ArrayBuffer) => new TextDecoder().decode(bytes);
    const missing = (why: string) => new Error(`the engine for this page is not here (${why}): stage it with bun run build:core-web`);
    let indexText: string;
    try {
        indexText = decode(await fetcher.get(`${base}index.json`));
    } catch (error) {
        throw missing(error instanceof Error ? error.message : String(error));
    }
    // A server that answers every address with the app's page has no index to give.
    if (!indexText.trimStart().startsWith('{')) throw missing('no index.json');
    const index = readIndex(indexText);
    const checked = async (listed: Listed): Promise<ArrayBuffer> => {
        const bytes = await fetcher.get(`${base}${listed.file}`);
        const hash = await fetcher.sha256(bytes);
        if (hash !== listed.sha256) throw new Error(`${listed.file} is not the file the engine’s index lists (its hash differs): it was not loaded`);
        return bytes;
    };
    const chosen = index.examples.find((e) => e.name === example);
    if (!chosen) throw new Error(`the engine for this page has no example patch '${example}'`);
    const [engine, patch, kinds] = await Promise.all([
        checked(index.engine),
        checked(chosen.patch).then(decode),
        Promise.all(
            index.kinds.map(async (kind): Promise<WebKind> => {
                const [manifest, inside, module] = await Promise.all([
                    checked(kind.manifest).then(decode),
                    kind.inside ? checked(kind.inside).then(decode) : Promise.resolve(undefined),
                    kind.module ? checked(kind.module) : Promise.resolve(undefined),
                ]);
                return { id: kind.id, manifest, ...(inside !== undefined ? { inside } : {}), ...(module ? { module } : {}) };
            }),
        ),
    ]);
    return { engine, kinds, patch, example };
}
