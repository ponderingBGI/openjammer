/**
 * The `oj` that the tests on a real engine run: the `src/core` integration
 * files, the `e2e/core-*` Playwright specs and `e2e-native/core-mode`. It is
 * the newer of `core/target/debug/oj` and `core/target/release/oj` (as the
 * desktop app picks it, `src-tauri/src/core_engine/locate.rs`): an older
 * release build left beside a fresh debug one would test an older protocol.
 *
 * Without a built `oj` those tests skip, and say so. With `OJ_REQUIRED=1` (CI's
 * "App on the core" job) a missing engine is an error instead, so a job that
 * is meant to run them can never pass by skipping them.
 */

import { existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The core's folder: the tests run from the repository's root. */
export const CORE = join(process.cwd(), 'core');

/**
 * The newest build of a file in `core/target`, or `undefined` when none is
 * built. Each file by itself: `bun run build:core-web` makes a new release
 * `oj` and leaves an old plugin host beside it.
 */
export const built = (file: string): string | undefined => ['target/debug', 'target/release']
    .map((folder) => join(CORE, folder, file))
    .filter((path) => existsSync(path))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

/** The newest `oj` in `core/target`, or `undefined` when none is built. */
export const OJ: string | undefined = built('oj');

/** Whether a missing engine fails the run instead of skipping it. */
const OJ_REQUIRED = process.env.OJ_REQUIRED === '1';

/**
 * Whether the caller must skip for want of an engine: `ready` says whether
 * what it needs is there (by default, a built `oj`), `needs` names it and how
 * to build it. A skip is announced once; under `OJ_REQUIRED=1` it throws
 * instead, which fails the whole file.
 */
export function skipWithoutOj(
    ready: boolean = OJ !== undefined,
    needs = 'the oj binary: build it with `cd core && cargo build -p oj`',
): boolean {
    if (ready) return false;
    if (OJ_REQUIRED) throw new Error(`OJ_REQUIRED=1 but this test cannot run: it needs ${needs}.`);
    console.warn(`[core integration] skipped: it needs ${needs}.`);
    return true;
}

/**
 * The environment for an engine a test starts with changes of its own, such
 * as a HOME of its own (its own keys, grants and caches). The engine builds
 * kinds with the `rustc` on the PATH, and with rustup that is a proxy which
 * finds its toolchains in RUSTUP_HOME, by default `~/.rustup` of HOME: a HOME
 * of the test's own would hide them, the engine would find no compiler, and
 * every kind not built before would not run. So RUSTUP_HOME and CARGO_HOME
 * stay this process's, whatever HOME becomes.
 */
export function engineEnv(changes: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
    const home = homedir();
    return {
        ...process.env,
        RUSTUP_HOME: process.env.RUSTUP_HOME || join(home, '.rustup'),
        CARGO_HOME: process.env.CARGO_HOME || join(home, '.cargo'),
        ...changes,
    };
}
