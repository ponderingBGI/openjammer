#!/usr/bin/env bun
/**
 * Stage the core for a page (plan step A13): the engine as one WebAssembly
 * module, every shipped kind built, and the patch a page starts with, laid
 * out as static files in `public/core-web/` with an index of their SHA-256
 * hashes. The page (`src/core/web/webAssets.ts`) fetches only files this
 * index names, from its own origin, and refuses any whose bytes are not the
 * ones listed.
 *
 *   bun run build:core-web [--debug]
 *
 *   public/core-web/index.json            what is here, with hashes
 *   public/core-web/oj_web.wasm           the engine (`core/oj-web`)
 *   public/core-web/oj_web_files.wasm     what reads sound files in the page's workers (`core/oj-web-files`)
 *   public/core-web/addons.json           the add-ons (`oj addons --json`), on as on a first run
 *   public/core-web/kinds.pack            every kind: its manifest, the patch it holds if it is made of
 *                                         one, and its module, one after another, compressed (gzip)
 *   public/core-web/examples/<name>.oj    a patch the page can start with, and beside it, when it has them,
 *   public/core-web/examples/<name>.oj.layout   where its cards are
 *   public/core-web/examples/<name>.oj.song     its song on the timeline
 *   public/core-web/examples/<name>.oj.groups   the groups it has, as `own` lines without the word
 *   public/core-web/examples/<name>.blobs/<hash>   the bytes it names
 *   public/core-web/sounds/<hash>         a sound a shipped instrument names
 *
 * A page fetches a sound once a patch needs it, never at its start, so the
 * service worker does not precache them (`vite.config.ts`).
 *
 * Only kinds shipped with Openjammer are staged: plugins, kinds run by a
 * worker program and kinds of this computer's own folders are left out, and
 * `oj` runs with an empty home so that no kind of this computer can stand in
 * for a shipped one. The kinds are built by `oj build --out`, which takes the
 * modules built ahead of time when `OJ_PREBUILT` names them and else needs
 * Rust with the `wasm32-unknown-unknown` target. `--debug` builds `oj` in the
 * debug profile (the engine module is always optimised: a debug build is too
 * slow for an audio thread).
 */
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { shippedSounds } from './shipped-sounds';

const root = resolve(import.meta.dir, '..');
const core = join(root, 'core');
const out = join(root, 'public', 'core-web');
const debug = process.argv.slice(2).includes('--debug');
/** The patches a page can start a project from, the first the one a first project is; with the bytes they name. */
const EXAMPLES = ['start', 'beat', 'loop-station', 'lofi', 'night-train'];
/** Patches the tests open in a page: staged like the others, offered to nobody. */
const FOR_TESTS = ['wobble', 'sampler', 'soundfont'];

function fail(message: string): never {
  console.error(`[core-web] ${message}`);
  process.exit(1);
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv = process.env): string {
  console.log(`[core-web] ${command} ${args.join(' ')}`);
  const ran = spawnSync(command, args, { cwd: core, env, encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'inherit'] });
  if (ran.status !== 0) fail(`${command} ${args[0]} failed`);
  return ran.stdout;
}

// Cargo runs in core/, so a relative target folder is core/'s.
const targetDir = process.env.CARGO_TARGET_DIR ? resolve(core, process.env.CARGO_TARGET_DIR) : join(core, 'target');
run('cargo', ['build', '--release', '-p', 'oj-web', '-p', 'oj-web-files', '--target', 'wasm32-unknown-unknown']);
run('cargo', ['build', '-p', 'oj', ...(debug ? [] : ['--release'])]);
const wasm = join(targetDir, 'wasm32-unknown-unknown', 'release');
const engine = join(wasm, 'oj_web.wasm');
const files = join(wasm, 'oj_web_files.wasm');
const oj = join(targetDir, debug ? 'debug' : 'release', process.platform === 'win32' ? 'oj.exe' : 'oj');
for (const made of [engine, files, oj]) if (!existsSync(made)) fail(`cargo did not leave ${made}`);

// An empty home: no kinds, plugins or trust mode of this computer.
const home = mkdtempSync(join(tmpdir(), 'oj-core-web-'));
const env: NodeJS.ProcessEnv = {
  PATH: process.env.PATH,
  HOME: home,
  XDG_CONFIG_HOME: join(home, 'config'),
  XDG_DATA_HOME: join(home, 'data'),
  XDG_CACHE_HOME: join(home, 'cache'),
  OJ_HOME: process.env.OJ_HOME ?? core,
  OJ_TRUST: 'open',
  ...(process.env.OJ_PREBUILT ? { OJ_PREBUILT: process.env.OJ_PREBUILT } : {}),
  ...(process.env.RUSTUP_HOME ? { RUSTUP_HOME: process.env.RUSTUP_HOME } : {}),
  ...(process.env.CARGO_HOME ? { CARGO_HOME: process.env.CARGO_HOME } : {}),
};
if (!env.RUSTUP_HOME && process.env.HOME) env.RUSTUP_HOME = join(process.env.HOME, '.rustup');
if (!env.CARGO_HOME && process.env.HOME) env.CARGO_HOME = join(process.env.HOME, '.cargo');

interface ListedKind {
  id: string;
  shipped?: boolean;
  plugin?: unknown;
  worker?: string;
}
const listed = JSON.parse(run(oj, ['kinds', '--json'], env)) as ListedKind[];
const shipped = new Set(listed.filter((k) => k.shipped && !k.plugin && !k.worker).map((k) => k.id));

const built = join(home, 'built');
run(oj, ['build', '--out', built], env);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'examples'), { recursive: true });

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
/** Copy a file in and say it as the index lists it. */
function put(from: string, to: string): { file: string; sha256: string } {
  copyFileSync(from, join(out, to));
  return { file: to, sha256: sha256(from) };
}

/** What an instance of a kind begins with, so that a page need not make one to ask it (`ModuleSize` in `src/core/web/webEngine.ts`). */
function sizeOf(module: string): { memory: number; state: number } {
  const { memory, oj_state_bytes } = new WebAssembly.Instance(new WebAssembly.Module(readFileSync(module))).exports as { memory: WebAssembly.Memory; oj_state_bytes(): number };
  return { memory: memory.buffer.byteLength, state: oj_state_bytes() };
}

const ids = readFileSync(join(built, 'kinds.txt'), 'utf8').split('\n').filter((id) => shipped.has(id));
const packed: Buffer[] = [];
/** Put a built file in the pack and say how long it is. */
function pack(file: string): number {
  const bytes = readFileSync(file);
  packed.push(bytes);
  return bytes.length;
}
const parts = ids.map((id) => {
  const [inside, module] = [join(built, `${id}.patch.oj`), join(built, `${id}.wasm`)];
  return {
    id,
    manifest: pack(join(built, `${id}.oj`)),
    ...(existsSync(inside) ? { inside: pack(inside) } : {}),
    ...(existsSync(module) ? { module: { bytes: pack(module), ...sizeOf(module) } } : {}),
  };
});
const kindsPack = join(home, 'kinds.pack');
writeFileSync(kindsPack, gzipSync(Buffer.concat(packed), { level: 9 }));
const kinds = { ...put(kindsPack, 'kinds.pack'), parts };
/** The kinds beside a patch (its groups) as the engine in a page says and takes them: `<kind>`, then `<kind> <change>` (`core/oj-web/src/own.rs`). */
function groupsOf(folder: string): string {
  const lines = (file: string) => readFileSync(file, 'utf8').split('\n').map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  return readdirSync(folder)
    .sort()
    .flatMap((kind) => [
      kind,
      // The first line of a manifest is its name.
      ...lines(join(folder, kind, 'kind.oj')).slice(1).map((line) => `${kind} ${line}`),
      ...lines(join(folder, kind, 'patch.oj')).map((line) => `${kind} ${line}`),
      ...lines(join(folder, kind, 'patch.oj.layout')).map((line) => `${kind} layout ${line}`),
    ])
    .join('\n');
}
const examples = [...EXAMPLES, ...FOR_TESTS].map((name) => {
  // One with more than its own files beside it has a folder, as a project does.
  const at = existsSync(join(core, 'examples', name)) ? join(core, 'examples', name) : join(core, 'examples');
  const entry: Record<string, unknown> = { name, patch: put(join(at, `${name}.oj`), `examples/${name}.oj`) };
  if (FOR_TESTS.includes(name)) entry.unlisted = true;
  for (const beside of ['layout', 'song']) {
    const file = `${name}.oj.${beside}`;
    if (existsSync(join(at, file))) entry[beside] = put(join(at, file), `examples/${file}`);
  }
  if (existsSync(join(at, 'kinds'))) {
    const groups = join(home, `${name}.oj.groups`);
    writeFileSync(groups, groupsOf(join(at, 'kinds')));
    entry.groups = put(groups, `examples/${name}.oj.groups`);
  }
  // The bytes the example names, under their hash: checked here, and again by the page.
  const stored = join(core, 'examples', `${name}.oj.blobs`);
  if (existsSync(stored)) {
    mkdirSync(join(out, 'examples', `${name}.blobs`), { recursive: true });
    entry.blobs = readdirSync(stored)
      .sort()
      .map((hash) => {
        if (!/^[0-9a-f]{64}$/.test(hash)) fail(`${stored}/${hash} is not named by a hash`);
        const listed = put(join(stored, hash), `examples/${name}.blobs/${hash}`);
        if (listed.sha256 !== hash) fail(`${stored}/${hash}: its bytes are not the ones its name says`);
        return listed;
      });
  }
  return entry;
});
const shippedFrom = env.OJ_HOME!;
let sounds: Array<{ file: string; sha256: string }> = [];
try {
  const hashes = shippedSounds(shippedFrom);
  if (hashes.length) mkdirSync(join(out, 'sounds'));
  sounds = hashes.map((hash) => put(join(shippedFrom, 'sounds', hash), `sounds/${hash}`));
} catch (error) {
  fail((error as Error).message);
}
const addons = join(home, 'addons.json');
writeFileSync(addons, run(oj, ['addons', '--json'], env));
const index = { version: 2, engine: put(engine, 'oj_web.wasm'), files: put(files, 'oj_web_files.wasm'), addons: put(addons, 'addons.json'), kinds, examples, sounds };
writeFileSync(join(out, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
rmSync(home, { recursive: true, force: true });

const size = (dir: string): number =>
  readdirSync(dir, { withFileTypes: true }).reduce((sum, e) => sum + (e.isDirectory() ? size(join(dir, e.name)) : readFileSync(join(dir, e.name)).length), 0);
console.log(`[core-web] ${parts.length} kinds, ${examples.length} example(s), ${sounds.length} sound(s), ${Math.round(size(out) / 1024)} KiB in ${out}`);
