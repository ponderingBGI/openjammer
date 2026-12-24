#!/usr/bin/env bun
/**
 * Check the core for a page as `bun run build:core-web` staged it, the way
 * the page checks it (`src/core/web/webAssets.ts`): `index.json` lists only
 * files of the shapes a page fetches, each one's bytes hash to what the index
 * says, the first example loads, and nothing is in the folder that the index
 * does not list (a file nobody checks would be served all the same). The
 * engine module must compile, and no kind may run a worker program or reach
 * outside itself (`needs`).
 *
 *   bun run check:core-web [folder]
 *
 * Exits 1, and says which file, on any difference.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { loadBundle, loadExample, reachesOutside, readIndex, type Fetcher } from '../src/core/web/webAssets';

// The staged folder; another (a test's copy) when named.
const out = resolve(process.argv[2] ?? join(import.meta.dir, '..', 'public', 'core-web'));

function fail(message: string): never {
  console.error(`[core-web] ${message}`);
  process.exit(1);
}

if (!existsSync(join(out, 'index.json'))) fail(`nothing is staged in ${out}: run \`bun run build:core-web\` first`);

const files: Fetcher = {
  async get(url) {
    const bytes = readFileSync(join(out, url));
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  },
  async sha256(bytes) {
    return createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
  },
};

let index;
try {
  index = readIndex(readFileSync(join(out, 'index.json'), 'utf8'));
} catch (error) {
  fail(`index.json: ${error instanceof Error ? error.message : String(error)}`);
}

const listed = [index.engine, index.addons, ...index.kinds.flatMap((k) => [k.manifest, k.inside, k.module]), ...index.examples.flatMap((e) => [e.patch, e.layout, e.song, ...(e.blobs ?? [])]), ...index.sounds].filter((f) => f !== undefined);
const named = new Set(listed.map((f) => f.file));

// Every file listed is there, and its bytes are the ones listed.
const differ: string[] = [];
for (const file of listed) {
  const path = join(out, file.file);
  if (!existsSync(path)) {
    differ.push(`${file.file}: listed, not there`);
    continue;
  }
  const hash = createHash('sha256').update(readFileSync(path)).digest('hex');
  if (hash !== file.sha256) differ.push(`${file.file}: its hash is ${hash}, the index says ${file.sha256}`);
}

// Nothing is there that the index does not list.
const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(dir, e.name)) : [relative(out, join(dir, e.name)).split('\\').join('/')]));
for (const file of walk(out)) if (file !== 'index.json' && !named.has(file)) differ.push(`${file}: there, not listed`);

if (differ.length) fail(`public/core-web does not match its index:\n  ${differ.join('\n  ')}`);

// No kind that runs a worker program or reaches outside itself (`needs net`, ...): those stay out of a page.
const outside = index.kinds.flatMap((kind) => {
  const why = reachesOutside(readFileSync(join(out, kind.manifest.file), 'utf8'));
  return why ? [`${kind.id}: ${why}`] : [];
});
if (outside.length) fail(`public/core-web holds kinds a page may not run:\n  ${outside.join('\n  ')}`);

// As the page loads it: the engine, every kind and the example it starts with.
const first = index.examples[0]?.name;
if (!first) fail('index.json lists no example for a page to start with');
try {
  const bundle = await loadBundle('', first, files);
  await WebAssembly.compile(bundle.engine);
  // Every kind a page has belongs to one add-on.
  for (const { id } of bundle.kinds) {
    const homes = bundle.addons.filter((a) => a.kinds.includes(id)).length;
    if (homes !== 1) throw new Error(`the kind '${id}' is in ${homes} add-ons of addons.json`);
  }
  // Every example, with the bytes it names.
  for (const { name } of index.examples.slice(1)) await loadExample('', name, files);
  console.log(`[core-web] ${listed.length} files match index.json; ${bundle.kinds.length} kinds and ${index.examples.length} examples load as a page loads them`);
} catch (error) {
  fail(`the page would not load it: ${error instanceof Error ? error.message : String(error)}`);
}
