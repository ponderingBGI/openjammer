#!/usr/bin/env bun
/**
 * Stage the new core for the desktop installers (parity item D4).
 *
 * Builds `oj` (with sound cards and MIDI: the `cpal` and `midir` features) and
 * `oj-plughost`, `oj-video` and `oj-link` in `core/`, builds every shipped kind ahead of time so that an
 * installed app needs no compiler, and lays it all out in `src-tauri/core-bundle/`:
 *
 *   core-bundle/bin/openjammer-oj-<target triple>[.exe]          Tauri sidecar
 *   core-bundle/bin/openjammer-oj-plughost-<target triple>[.exe] Tauri sidecar
 *   core-bundle/bin/openjammer-oj-video-<target triple>[.exe]    Tauri sidecar
 *   core-bundle/bin/openjammer-oj-link-<target triple>[.exe]     Tauri sidecar
 *   core-bundle/share/kinds/<kind>/...                            resources: core/kinds
 *   core-bundle/share/addons/<id>/addon.oj                       resources: core/addons
 *   core-bundle/share/prebuilt/{index,<kind>.wasm}                resources: core/prebuilt
 *   core-bundle/share/sounds/<hash>                               resources: core/sounds
 *   core-bundle/share/licenses/...                                resources: core/licenses
 *
 * and, for the page in the app, what reads sound files (`sound-reader.ts`) in
 * `public/core-web/`: build the bundle before the app.
 *
 * `src-tauri/tauri.core.conf.json` adds the four programs as sidecars (Tauri puts
 * them beside the app's own program and signs them with it on macOS) and the
 * `share/` folder as the resources' `core/`. `src-tauri/src/core_engine/locate.rs`
 * finds them there:
 *
 *   bun run build:core-bundle [--target <triple>] [--debug]
 *   bun tauri build --config src-tauri/tauri.core.conf.json [--target <triple>]
 *
 * `--target` cross-builds the programs (the macOS x86_64 installer is built
 * on an arm64 runner); the kinds are WebAssembly and are built by an `oj` for
 * this computer. `--debug` builds the debug profile (faster, for trying the
 * wiring). `OPENJAMMER_CORE_JUCE=1` builds `oj-plughost` with its JUCE backend
 * (VST3, and AU on macOS); the installer workflows (release, build-installers)
 * turn it on, and it is off for a local run that does not set it.
 *
 * `share/licenses/` carries this repository's `LICENSE`, `LICENSE-EXCEPTION.md`
 * and `THIRD-PARTY-LICENSES.md`, and with JUCE the licence texts of the JUCE
 * tree that was compiled (`scripts/core-bundle-licenses.ts`); the bundle fails
 * if one of them cannot be found.
 *
 * `--headless` builds the download for a server instead (`scripts/core-bundle-headless.ts`):
 * `oj` alone, without the sound card and MIDI features and without the programs beside it,
 * staged in `dist-headless/oj-<version>/` (`bin/oj` and the same `share/`) and
 * packed as `dist-headless/oj-<version>-<target>.tar.xz` with its `.sha256`:
 *
 *   bun run build:core-bundle --headless [--target x86_64-unknown-linux-musl] [--version 0.0.4-canari.68]
 *
 * Its target is x86_64-unknown-linux-musl unless `--target` says another; its
 * version is `package.json`'s (which a release stamps) unless `--version` says
 * another.
 */
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { hostingOutDir, readJuceRecord, stageLicenses, type JuceRecord } from './core-bundle-licenses.ts';
import { HEADLESS_TARGET, headlessArchive, headlessFolder, packHeadless, runsHere } from './core-bundle-headless.ts';
import { shippedSounds } from './shipped-sounds.ts';
import { soundReaderBuildCommand, stageSoundReader } from './sound-reader.ts';

const root = resolve(import.meta.dir, '..');
const core = join(root, 'core');
const argv = process.argv.slice(2);
const debug = argv.includes('--debug');
const headless = argv.includes('--headless');
const targetAt = argv.indexOf('--target');
const target = targetAt >= 0 ? argv[targetAt + 1] : headless ? HEADLESS_TARGET : undefined;
if (targetAt >= 0 && !target) fail('--target needs a target triple, such as aarch64-apple-darwin');
const versionAt = argv.indexOf('--version');
if (versionAt >= 0 && !headless) fail('--version names the headless download: give it with --headless');
const version = versionAt >= 0 ? argv[versionAt + 1] : (JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string }).version;
if (!version) fail('--version needs a version, such as 0.0.4-canari.68');
// The headless download builds no plugin host, so JUCE has nothing to go into.
const juce = !headless && ['1', 'true', 'yes', 'on'].includes((process.env.OPENJAMMER_CORE_JUCE ?? '').trim().toLowerCase());
let folder = '';
try {
  folder = headlessFolder(version);
} catch (error) {
  if (headless) fail((error as Error).message);
}
const headlessDir = join(root, 'dist-headless');
const out = headless ? join(headlessDir, folder) : join(root, 'src-tauri', 'core-bundle');
const profile = debug ? 'debug' : 'release';

function fail(message: string): never {
  console.error(`[core-bundle] ${message}`);
  process.exit(1);
}

/**
 * Run `cargo build` with JSON messages (diagnostics are still rendered on
 * standard error) and return them: they name the programs built, wherever
 * `CARGO_TARGET_DIR` puts them, and the build scripts' OUT_DIRs.
 */
function cargoBuild(args: string[], what: string): string {
  const all = [...args, '--message-format=json-render-diagnostics'];
  console.log(`[core-bundle] cargo ${all.join(' ')}`);
  const ran = spawnSync('cargo', all, {
    cwd: core,
    stdio: ['inherit', 'pipe', 'inherit'],
    encoding: 'utf8',
    maxBuffer: 1 << 30,
  });
  if (ran.status !== 0) fail(what);
  return ran.stdout;
}

/** The executable cargo built for `name`, from its JSON messages. */
function builtProgram(messages: string, name: string): string {
  let found: string | undefined;
  for (const line of messages.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    try {
      const m = JSON.parse(line) as { reason?: string; target?: { name?: string; kind?: string[] }; executable?: string | null };
      if (m.reason === 'compiler-artifact' && m.target?.name === name && m.target.kind?.includes('bin') && m.executable) {
        found = m.executable;
      }
    } catch {
      // not a message
    }
  }
  if (!found || !existsSync(found)) fail(`cargo did not report a built ${name}`);
  return found;
}

/** The target triple of the Rust compiler on this computer. */
function hostTriple(): string {
  const ran = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  const host = ran.stdout?.match(/^host: (\S+)$/m)?.[1];
  if (ran.status !== 0 || !host) fail('cannot ask rustc for this computer\'s target triple');
  return host;
}

// Asked before anything is built: a sound that is wrong is said at once.
let sounds: string[] = [];
try {
  sounds = shippedSounds(core);
} catch (error) {
  fail((error as Error).message);
}

const host = hostTriple();
const triple = target ?? host;
const exe = triple.includes('windows') ? '.exe' : '';

// Headless: `oj` alone, with its default features (no sound card, no MIDI).
// Live video on Linux is behind a feature, since it needs PipeWire's headers.
const features = ['oj/cpal', 'oj/midir', 'oj-link/link', ...(triple.includes('linux') ? ['oj-video/pipewire'] : []), ...(juce ? ['oj-plughost/juce'] : [])];
const args = headless
  ? ['build', '-p', 'oj']
  : ['build', '-p', 'oj', '-p', 'oj-plughost', '-p', 'oj-video', '-p', 'oj-link', '--features', features.join(',')];
if (!debug) args.push('--release');
if (target) args.push('--target', target);
const messages = cargoBuild(
  args,
  headless
    ? `oj did not build for ${triple} (rustup target add ${triple}; a musl target also needs musl-tools for any C a dependency compiles)`
    : 'the core did not build (on Linux the cpal and midir features need libasound2-dev, and live video libpipewire-0.3-dev and libclang-dev; the juce feature needs CMake and a C++ compiler)',
);

if (!headless) {
  cargoBuild(soundReaderBuildCommand().slice(1), 'what reads sound files in the page did not build (rustup target add wasm32-unknown-unknown)');
  stageSoundReader();
}

// The JUCE tree that was compiled, whose licence texts the bundle carries.
let juceRecord: JuceRecord | undefined;
if (juce) {
  const outDir = hostingOutDir(messages);
  if (!outDir) fail('cargo did not report the oj-hosting build script, so the JUCE tree behind its licence texts is unknown');
  try {
    juceRecord = readJuceRecord(join(outDir, 'juce-source.txt'));
  } catch (error) {
    fail(`cannot tell which JUCE tree was compiled: ${(error as Error).message}`);
  }
  console.log(`[core-bundle] JUCE ${juceRecord.version} compiled from ${juceRecord.source}`);
}

if (headless) rmSync(headlessDir, { recursive: true, force: true });
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'bin'), { recursive: true });
if (headless) {
  // `oj` finds `share/` beside its own folder, with no OJ_HOME.
  copyFileSync(builtProgram(messages, 'oj'), join(out, 'bin', `oj${exe}`));
  chmodSync(join(out, 'bin', `oj${exe}`), 0o755);
} else {
  // Tauri wants each sidecar named with the target triple it runs on; it drops
  // the triple when it installs it beside the app.
  for (const [from, to] of [
    ['oj', 'openjammer-oj'],
    ['oj-plughost', 'openjammer-oj-plughost'],
    ['oj-video', 'openjammer-oj-video'],
    ['oj-link', 'openjammer-oj-link'],
  ] as const) {
    copyFileSync(builtProgram(messages, from), join(out, 'bin', `${to}-${triple}${exe}`));
  }
}

// The shipped kinds, without what `oj` keeps beside them: its cache, and
// stray built modules (`oj` runs those only from a `.frozen` folder).
const share = join(out, 'share');
cpSync(join(core, 'kinds'), join(share, 'kinds'), {
  recursive: true,
  filter: (path) => basename(path) !== '.cache' && !path.endsWith('.wasm'),
});

cpSync(join(core, 'addons'), join(share, 'addons'), { recursive: true });

// The sounds its instruments name, with the list of where each came from.
mkdirSync(join(share, 'sounds'));
const listed = existsSync(join(core, 'sounds', 'SOURCES.md')) ? ['SOURCES.md'] : [];
for (const name of [...sounds, ...listed]) copyFileSync(join(core, 'sounds', name), join(share, 'sounds', name));

// The kinds built ahead of time, by an `oj` that runs here: the one just built
// (a static musl `oj` runs on any Linux of its processor), or one built for
// this computer when the programs were cross-built. That one is a debug build:
// it makes the same files, and optimising it took a Mac installer 14 minutes.
let hostOj = builtProgram(messages, 'oj');
if (!runsHere(triple, host)) {
  hostOj = builtProgram(cargoBuild(['build', '-p', 'oj'], 'the oj that builds the kinds did not build'), 'oj');
}
// The kinds are built from the copy that ships, so the keys in the index are
// of exactly the source the app carries.
const env = { ...process.env, OJ_HOME: share };
const prebuilt = join(share, 'prebuilt');
for (const word of ['build', 'check']) {
  console.log(`[core-bundle] oj prebuilt ${word} ${prebuilt}`);
  const ran = spawnSync(hostOj, ['prebuilt', word, prebuilt], { cwd: core, env, stdio: 'inherit' });
  if (ran.status !== 0) fail(`oj prebuilt ${word} failed (kinds build with: rustup target add wasm32-unknown-unknown)`);
}
// `oj` keeps a cache beside the kinds it builds; the app does not carry it.
rmSync(join(share, 'kinds', '.cache'), { recursive: true, force: true });

// The licences: this repository's, and with JUCE the texts of the tree compiled.
try {
  const staged = stageLicenses({ repoRoot: root, share, juce: juceRecord });
  console.log(`[core-bundle] staged ${staged.length} licence texts in ${join(share, 'licenses')}`);
} catch (error) {
  fail((error as Error).message);
}

if (headless) {
  // The same files pack to the same bytes: every time in the archive is the
  // commit's (or SOURCE_DATE_EPOCH's).
  const commit = spawnSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8' });
  const mtime = Number(process.env.SOURCE_DATE_EPOCH || commit.stdout?.trim());
  if (!Number.isFinite(mtime) || mtime <= 0) {
    fail('the headless archive needs a time for its files: set SOURCE_DATE_EPOCH, or build in a git checkout');
  }
  let packed: { archive: string; sha256: string };
  try {
    packed = packHeadless({ parent: headlessDir, folder, outDir: headlessDir, archive: headlessArchive(version, triple), mtime });
  } catch (error) {
    fail((error as Error).message);
  }
  console.log(`[core-bundle] staged ${profile} headless oj ${version} for ${triple} in ${out}`);
  console.log(`[core-bundle] packed ${packed.archive} and ${basename(packed.sha256)}`);
} else {
  console.log(
    `[core-bundle] staged ${profile} openjammer-oj, openjammer-oj-plughost, openjammer-oj-video and openjammer-oj-link for ${triple}` +
      `${juce ? ' (plugin host with JUCE)' : ''}, the shipped kinds, their prebuilt modules and the licences in ${out}`,
  );
}
