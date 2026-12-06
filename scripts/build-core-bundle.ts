#!/usr/bin/env bun
/**
 * Stage the new core for the desktop installers (parity item D4).
 *
 * Builds `oj` (with sound cards and MIDI: the `cpal` and `midir` features) and
 * `oj-plughost` in `core/`, then copies them with the shipped kinds into
 * `src-tauri/core-bundle/`:
 *
 *   core-bundle/bin/oj[.exe]
 *   core-bundle/bin/oj-plughost[.exe]
 *   core-bundle/kinds/<kind>/...
 *
 * `src-tauri/tauri.core.conf.json` carries that folder into the app's
 * resources as `core/`, where core mode looks first
 * (`src-tauri/src/core_engine/locate.rs`):
 *
 *   bun run build:core-bundle
 *   bun tauri build --config src-tauri/tauri.core.conf.json
 *
 * `--debug` builds the debug profile (faster, for trying the wiring).
 */
import { copyFileSync, cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = resolve(import.meta.dir, '..');
const core = join(root, 'core');
const out = join(root, 'src-tauri', 'core-bundle');
const debug = process.argv.includes('--debug');
const profile = debug ? 'debug' : 'release';
const exe = process.platform === 'win32' ? '.exe' : '';

const args = ['build', '-p', 'oj', '-p', 'oj-plughost', '--features', 'oj/cpal,oj/midir'];
if (!debug) args.push('--release');
console.log(`[core-bundle] cargo ${args.join(' ')}`);
const built = spawnSync('cargo', args, { cwd: core, stdio: 'inherit' });
if (built.status !== 0) {
  console.error('[core-bundle] the core did not build (on Linux the cpal and midir features need libasound2-dev)');
  process.exit(built.status ?? 1);
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'bin'), { recursive: true });
for (const name of ['oj', 'oj-plughost']) {
  const from = join(core, 'target', profile, `${name}${exe}`);
  if (!existsSync(from)) {
    console.error(`[core-bundle] ${from} is missing after the build`);
    process.exit(1);
  }
  copyFileSync(from, join(out, 'bin', `${name}${exe}`));
}
// Built modules beside a kind's source are left out: `oj` runs only the ones in a
// patch's `.frozen` folder, and builds the shipped kinds itself.
cpSync(join(core, 'kinds'), join(out, 'kinds'), { recursive: true, filter: (path) => !path.endsWith('.wasm') });
console.log(`[core-bundle] staged ${profile} oj, oj-plughost and the shipped kinds in ${out}`);
