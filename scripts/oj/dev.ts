// scripts/oj/dev.ts — the one-command native dev loop.
//
//   oj dev            run the native app (builds core/'s `oj` and plugin host
//                     first): Vite HMR, one terminal, unified logs, clean
//                     Ctrl+C. The plugin host opens CLAP plugins.
//   oj dev --all      also build the plugin host with JUCE, for VST3 and AU, as
//                     the installers ship it (alias --plugins).
//   oj dev <flags>    any other flags pass straight through to `tauri dev`
//                     (e.g. --release, -f <feature>, --additional-watch-folders).
//
// DELEGATION IS THE DESIGN. The hardest part of a cross-platform dev loop —
// recursive Windows process-tree teardown + correct Ctrl+C — is already solved
// in Rust inside the Tauri CLI (`@tauri-apps/cli`, a pinned devDependency). It
// runs `beforeDevCommand` (`bun run dev` → Vite) via `cmd /S /C` on Windows /
// `sh -c` on Unix and, on shutdown, kills the whole tree (PowerShell recursive
// kill on Windows, embedded shell script on Unix). So this wrapper owns NO
// signal-handling, process-group, or taskkill code: it inherits stdio and lets
// Ctrl+C reach the `tauri` child directly. DO NOT add a SIGINT/SIGTERM handler
// here — on Windows that re-introduces the orphaned-process-tree risk this
// design exists to avoid (Bun's proc.kill() ignores the signal and force-kills
// only the immediate child). agents.md: "fallbacks only at edges we don't own".

import { existsSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { tier1Summary } from './lib/prereqs';

const ROOT = resolve(import.meta.dir, '..', '..');

// The absolute path to the running bun binary. On Windows `bun` is often a `.cmd`
// shim (npm global install), which Bun.spawn can't reliably launch in a no-console
// / background context — spawning the real exe by absolute path avoids PATH and
// `.cmd` resolution entirely.
const BUN = process.execPath;

const PI_PKG = '@earendil-works/pi-coding-agent';
const PI_STAMP = 'src-tauri/binaries/openjammer-pi-runtime.json';

export interface NativeDevOptions {
  /** What goes on to `tauri dev`. */
  passthrough: string[];
  /** Build the core's plugin host with JUCE (VST3, and AU on macOS). */
  juce: boolean;
}

/** The native loop: preflight, lazy Pi, the core, then delegate to `tauri dev`. */
export async function dev(rawArgs: string[]): Promise<number> {
  const opts = parseNativeDevOptions(rawArgs);

  // 1. Native-readiness soft warning. Probes the tier-1 build prereqs (Rust +
  //    per-OS MSVC/WebView2 / Xcode CLT / Linux libs) and, if any are missing,
  //    names them and points at `oj setup` — then CONTINUES (degraded-but-safe:
  //    tauri/cargo still surfaces the real error, and an expert isn't blocked).
  const readiness = await tier1Summary();
  if (!readiness.ok) {
    const missing = readiness.missing.map((m) => m.label).join(', ');
    process.stdout.write(
      `[oj dev] native build prerequisites missing: ${missing}\n` +
        '          run `bun run oj setup` to install them — continuing anyway…\n',
    );
  }

  // 2. Lazy Pi sidecar: rebuild only when the stamp is stale/missing (moved out
  //    of tauri.conf beforeDevCommand so warm starts are near-instant).
  const piCode = await ensurePiSidecar();
  if (piCode !== 0) {
    process.stdout.write(
      '[pi] sidecar build failed — continuing without it (Ctrl+K AI may be unavailable in dev).\n',
    );
  }

  // 2b. Build the core's `oj` and plugin host where a development build of the
  //     app looks for them (`core/target`, see
  //     src-tauri/src/core_engine/locate.rs). A failed build does not stop the
  //     loop: the window says the engine is missing.
  if (!isHelpLike(opts.passthrough)) {
    process.stdout.write('[core] building oj and oj-plughost…\n');
    const coreCode = await spawnInherited(coreBuildCommand(), {
      notFoundHint: 'is Rust installed? run `bun run oj setup`.',
    });
    if (coreCode !== 0) {
      process.stdout.write('[core] the build failed — continuing; the window will say the engine is missing.\n');
    } else if (opts.juce) {
      // VST3/AU in the core's own plugin host: a second build, so that when the
      // JUCE build cannot be made here the CLAP host just built stays in place.
      process.stdout.write('[core] building oj-plughost with JUCE (VST3/AU)…\n');
      const juceCode = await spawnInherited(coreJuceBuildCommand(), {
        notFoundHint: 'is Rust installed? run `bun run oj setup`.',
      });
      if (juceCode !== 0) {
        process.stdout.write('[core] the JUCE build failed — continuing with CLAP plugins only.\n');
      }
    }
    // A release app does not look in core/target (it is not a development
    // build there): name the core just built for it.
    Object.assign(process.env, releaseCoreEnv(opts.passthrough, process.env, existsSync));
  }

  // 3. Print the controls once, then delegate the whole lifecycle to the Tauri
  //    CLI. Inherit stdio so logs are unified and Ctrl+C reaches `tauri`
  //    directly. NO keypress/signal handler — the window auto-opens, edits
  //    hot-reload (src) or restart it (Rust), and Tauri owns clean teardown.
  //    A keypress menu would mean taking that teardown back (Bun can't kill a
  //    process tree on Windows) — so we print the controls instead of faking a
  //    Vite-style menu that the non-TTY child can't deliver anyway.
  if (!isHelpLike(opts.passthrough)) printControls(opts.juce);
  return spawnInherited([BUN, 'run', 'tauri', 'dev', ...opts.passthrough], {
    notFoundHint: 'is `@tauri-apps/cli` installed? run `bun install`.',
  });
}

/** The one-time "what's happening + how to drive it" banner for `bun native`. */
function printControls(juce: boolean): void {
  const host = juce ? 'CLAP, VST3 and AU (JUCE)' : 'CLAP (`bun native --all` adds VST3 and AU; the first build takes minutes)';
  process.stdout.write(
    '\n  OpenJammer · native dev\n' +
      '  The desktop window opens on its own once the app builds.\n' +
      `  Plugin host: ${host}\n` +
      '    • edit src/**            → window hot-reloads instantly\n' +
      '    • edit src-tauri/**      → window rebuilds + restarts\n' +
      '    • Ctrl+C                 → stop everything\n' +
      '  Live logs (Vite + Rust engine) stream below.\n\n',
  );
}

/** Take `--all` (or `--plugins`) out of the arguments; the rest is Tauri's. */
export function parseNativeDevOptions(args: string[]): NativeDevOptions {
  const ours = new Set(['--all', '--plugins']);
  return { passthrough: args.filter((a) => !ours.has(a)), juce: args.some((a) => ours.has(a)) };
}

/** The build of the core's programs a development app runs: with sound and MIDI, into `core/target`. */
export function coreBuildCommand(): string[] {
  return [
    'cargo', 'build',
    '--manifest-path', join(ROOT, 'core', 'Cargo.toml'),
    '--target-dir', join(ROOT, 'core', 'target'),
    '-p', 'oj', '-p', 'oj-plughost',
    '--features', 'oj/cpal,oj/midir',
  ];
}

/** The core's plugin host again, with JUCE for VST3 and AU (`bun native --all`). */
export function coreJuceBuildCommand(): string[] {
  return [
    'cargo', 'build',
    '--manifest-path', join(ROOT, 'core', 'Cargo.toml'),
    '--target-dir', join(ROOT, 'core', 'target'),
    '-p', 'oj-plughost',
    '--features', 'oj-plughost/juce',
  ];
}

/**
 * The environment that points a release app (`--release`, `-r`) at the core
 * built in `core/target/debug`: a release build only finds an installed core
 * (src-tauri/src/core_engine/locate.rs, `dev_core`). What the person already
 * set wins, and nothing is named that is not there.
 */
export function releaseCoreEnv(
  args: string[],
  env: Record<string, string | undefined>,
  exists: (path: string) => boolean,
): Record<string, string> {
  // Tauri's own flags, then after `--` cargo's (which may say `--release`
  // too), then after a second `--` the app's.
  const first = args.indexOf('--');
  const second = first === -1 ? -1 : args.indexOf('--', first + 1);
  const build = second === -1 ? args : args.slice(0, second);
  if (!build.some((a) => a === '--release' || a === '-r')) return {};
  const oj = join(ROOT, 'core', 'target', 'debug', process.platform === 'win32' ? 'oj.exe' : 'oj');
  if (env.OPENJAMMER_OJ || !exists(oj)) return {};
  return env.OJ_HOME ? { OPENJAMMER_OJ: oj } : { OPENJAMMER_OJ: oj, OJ_HOME: join(ROOT, 'core') };
}

function isHelpLike(args: string[]): boolean {
  return args.some((a) => a === '--help' || a === '-h' || a === '--version' || a === '-V');
}

/**
 * Rebuild the bundled Pi runtime only when needed. Returns 0 when up-to-date or
 * rebuilt successfully, non-zero on a build failure. Never throws — a Pi problem
 * must not block the native dev loop.
 */
async function ensurePiSidecar(): Promise<number> {
  if (truthyEnv(process.env.OJ_DEV_SKIP_PI)) {
    process.stdout.write('[pi] OJ_DEV_SKIP_PI set — skipping sidecar build.\n');
    return 0;
  }

  const installed = await readJson(join(ROOT, 'node_modules', ...PI_PKG.split('/'), 'package.json'));
  const installedVersion = asString(installed?.version);
  if (!installedVersion) {
    process.stdout.write(`[pi] ${PI_PKG} not found in node_modules — skipping sidecar build.\n`);
    return 0;
  }

  const stamp = await readJson(join(ROOT, PI_STAMP));
  const stampVersion = asString(stamp?.version);
  const binaryName = asString(stamp?.binary);
  const binaryPresent =
    !!binaryName && (await Bun.file(join(ROOT, 'src-tauri', 'binaries', binaryName)).exists());

  if (stampVersion === installedVersion && binaryPresent) {
    return 0; // up-to-date — nothing to build, stay quiet
  }

  process.stdout.write(
    `[pi] building sidecar for ${PI_PKG}@${installedVersion} (${stampVersion ?? 'none'} → ${installedVersion})…\n`,
  );
  return spawnInherited([BUN, 'run', 'build:pi-runtime'], {
    notFoundHint: 'run `bun install`.',
  });
}

interface SpawnOpts {
  notFoundHint: string;
}

/**
 * Spawn a child with fully inherited stdio (so logs stream live and Ctrl+C is
 * delivered by the console to the child). Returns the child's exit code; maps a
 * missing executable to a clear message + code 127.
 */
async function spawnInherited(cmd: string[], opts: SpawnOpts): Promise<number> {
  try {
    const proc = Bun.spawn(cmd, {
      cwd: ROOT,
      stdio: ['inherit', 'inherit', 'inherit'],
      env: process.env,
    });
    return await proc.exited;
  } catch (e) {
    process.stderr.write(`oj dev: could not run \`${cmd[0]}\` — ${opts.notFoundHint}\n`);
    process.stderr.write(`  (${(e as Error).message})\n`);
    return 127;
  }
}

function truthyEnv(v: string | undefined): boolean {
  return v === '1' || v === 'true' || v === 'yes';
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

async function readJson(path: string): Promise<Record<string, unknown> | null> {
  try {
    const f = Bun.file(path);
    if (!(await f.exists())) return null;
    return JSON.parse(await f.text());
  } catch {
    return null;
  }
}
