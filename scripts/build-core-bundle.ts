#!/usr/bin/env bun
/**
 * Stage the new core for the desktop installers (parity item D4).
 *
 * Builds `oj` (with sound cards and MIDI: the `cpal` and `midir` features) and
 * `oj-plughost` in `core/`, builds every shipped kind ahead of time so that an
 * installed app needs no compiler, and lays it all out in `src-tauri/core-bundle/`:
 *
 *   core-bundle/bin/openjammer-oj-<target triple>[.exe]          Tauri sidecar
 *   core-bundle/bin/openjammer-oj-plughost-<target triple>[.exe] Tauri sidecar
 *   core-bundle/share/kinds/<kind>/...                            resources: core/kinds
 *   core-bundle/share/prebuilt/{index,<kind>.wasm}                resources: core/prebuilt
 *
 * `src-tauri/tauri.core.conf.json` adds the two programs as sidecars (Tauri puts
 * them beside the app's own program and signs them with it on macOS) and the
 * `share/` folder as the resources' `core/`. `src-tauri/src/core_engine/locate.rs`
 * finds them there:
 *
 *   bun run build:core-bundle [--target <triple>] [--debug]
 *   bun tauri build --config src-tauri/tauri.core.conf.json [--target <triple>]
 *
 * `--target` cross-builds the two programs (the macOS x86_64 installer is built
 * on an arm64 runner); the kinds are WebAssembly and are built by an `oj` for
 * this computer. `--debug` builds the debug profile (faster, for trying the
 * wiring). `OPENJAMMER_CORE_JUCE=1` builds `oj-plughost` with its JUCE backend
 * (VST3, and AU on macOS); the installer workflows (release, build-installers)
 * turn it on, and it is off for a local run that does not set it.
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dir, '..');
const core = join(root, 'core');
const out = join(root, 'src-tauri', 'core-bundle');
const argv = process.argv.slice(2);
const debug = argv.includes('--debug');
const targetAt = argv.indexOf('--target');
const target = targetAt >= 0 ? argv[targetAt + 1] : undefined;
if (targetAt >= 0 && !target) fail('--target needs a target triple, such as aarch64-apple-darwin');
const juce = ['1', 'true', 'yes', 'on'].includes((process.env.OPENJAMMER_CORE_JUCE ?? '').trim().toLowerCase());
const profile = debug ? 'debug' : 'release';

function fail(message: string): never {
  console.error(`[core-bundle] ${message}`);
  process.exit(1);
}

function run(command: string, args: string[], what: string) {
  console.log(`[core-bundle] ${command} ${args.join(' ')}`);
  const ran = spawnSync(command, args, { cwd: core, stdio: 'inherit' });
  if (ran.status !== 0) fail(what);
}

/** The target triple of the Rust compiler on this computer. */
function hostTriple(): string {
  const ran = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  const host = ran.stdout?.match(/^host: (\S+)$/m)?.[1];
  if (ran.status !== 0 || !host) fail('cannot ask rustc for this computer\'s target triple');
  return host;
}

const host = hostTriple();
const triple = target ?? host;
const exe = triple.includes('windows') ? '.exe' : '';
const hostExe = host.includes('windows') ? '.exe' : '';

const features = ['oj/cpal', 'oj/midir', ...(juce ? ['oj-plughost/juce'] : [])];
const args = ['build', '-p', 'oj', '-p', 'oj-plughost', '--features', features.join(',')];
if (!debug) args.push('--release');
if (target) args.push('--target', target);
run(
  'cargo',
  args,
  'the core did not build (on Linux the cpal and midir features need libasound2-dev; the juce feature needs CMake and a C++ compiler)',
);
const built = join(core, 'target', ...(target ? [target] : []), profile);

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'bin'), { recursive: true });
// Tauri wants each sidecar named with the target triple it runs on; it drops
// the triple when it installs it beside the app.
for (const [from, to] of [
  ['oj', 'openjammer-oj'],
  ['oj-plughost', 'openjammer-oj-plughost'],
]) {
  const file = join(built, `${from}${exe}`);
  if (!existsSync(file)) fail(`${file} is missing after the build`);
  copyFileSync(file, join(out, 'bin', `${to}-${triple}${exe}`));
}

// The shipped kinds, without what `oj` keeps beside them: its cache, and
// stray built modules (`oj` runs those only from a `.frozen` folder).
const share = join(out, 'share');
cpSync(join(core, 'kinds'), join(share, 'kinds'), {
  recursive: true,
  filter: (path) => basename(path) !== '.cache' && !path.endsWith('.wasm'),
});

// The kinds built ahead of time, by an `oj` that runs here: the one just built,
// or one built for this computer when the programs were cross-built.
let hostOj = join(built, `oj${hostExe}`);
if (triple !== host) {
  const hostArgs = ['build', '-p', 'oj'];
  if (!debug) hostArgs.push('--release');
  run('cargo', hostArgs, 'the oj that builds the kinds did not build');
  hostOj = join(core, 'target', profile, `oj${hostExe}`);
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

console.log(
  `[core-bundle] staged ${profile} openjammer-oj and openjammer-oj-plughost for ${triple}` +
    `${juce ? ' (plugin host with JUCE)' : ''}, the shipped kinds and their prebuilt modules in ${out}`,
);
