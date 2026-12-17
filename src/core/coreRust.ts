/**
 * The app's Rust compiler on the page, for nodes the assistant writes in Rust
 * (`src-tauri/src/core_engine/rust.rs`): what Settings shows (`useRustState`)
 * and what the assistant's `write_node` waits for (`ensureRust`), with the
 * install it waits on shown as one pill on its message (`useRustWait`).
 *
 * The install is the app's: the page only asks (`installRustFromApp`, the
 * assistant's guarded path: after a no the app answers `declined` with no
 * dialog) and follows the `core-rust-progress` event.
 */

import { useEffect, useState } from 'react';
import type { DesktopBridge } from './desktopBridge';
import { tauriBridge } from './desktopBridge';
import { useRustWait } from './rustWait';
import { followRust, installRustFromApp, rustStateFromApp, type RustSaid, type RustState } from './desktopEngine';

/**
 * The app's Rust as it is now, followed: null until the app answered, and
 * always null outside the desktop app.
 */
export function useRustState(bridge: DesktopBridge | null = tauriBridge()): RustState | null {
    const [state, setState] = useState<RustState | null>(null);
    useEffect(() => {
        if (!bridge) return undefined;
        let live = true;
        // An event newer than the first answer wins: the answer only fills in.
        let heard = false;
        let stop: (() => void) | null = null;
        // The state is read once the listening began, so an end said meanwhile is not lost.
        const listening = followRust((next) => {
            heard = true;
            if (live) setState(next);
        }, bridge)?.then((off) => {
            if (live) stop = off;
            else off();
        }, () => {});
        void (listening ?? Promise.resolve()).then(() => rustStateFromApp(bridge)?.then((now) => {
            if (live && !heard) setState(now);
        }, () => {}));
        return () => {
            live = false;
            stop?.();
        };
    }, [bridge]);
    return state;
}


/** A size as Settings shows it: whole megabytes (decimal, as a download is said). */
export function megabytes(bytes: number): string {
    return `${Math.max(1, Math.round(bytes / 1_000_000))} MB`;
}

/** How long `write_node` waits for an install it started or found under way. */
export const RUST_INSTALL_WAIT_MS = 10 * 60_000;
/** How often it asks the app again meanwhile, in case an event was missed. */
const RUST_LOOK_MS = 1_000;

/** What `ensureRust` comes to: ready (and whether the compiler is fenced in), or why not, in one sentence. */
export type RustReady = { ok: true; confined: boolean } | { ok: false; summary: string };

/** What the assistant hears when there is no Rust to write in. Short, and it points to kind.sig. */
export const RUST_DECLINED = 'Rust is not installed: the person said no. Write it in kind.sig instead (language "sig"); they can install Rust in Settings.';
export const RUST_CANCELLED = 'Rust is not installed: the install was cancelled. Write it in kind.sig instead (language "sig").';
export const rustFailed = (sentence: string) => `Rust is not installed: ${sentence.replace(/[.\s]+$/, '')}. Write it in kind.sig instead (language "sig").`;
export const rustStillInstalling = (minutes: number) => `Rust is still being installed after ${minutes} min. Call again once it is done, or write it in kind.sig (language "sig").`;

const said = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * Make sure the app has Rust before a Rust node is written. Installed: ready.
 * Absent or failed before: ask the app through the assistant's guarded install
 * (`core_rust_install`; a no is remembered there and answered `declined` from
 * then on, with no dialog). Installing (started now, or found under way): wait
 * for its end, at most `waitMs`, while `useRustWait` says how far it is.
 */
export async function ensureRust(bridge: DesktopBridge | null = tauriBridge(), waitMs = RUST_INSTALL_WAIT_MS): Promise<RustReady> {
    const ask = rustStateFromApp(bridge);
    const install = installRustFromApp(bridge);
    if (!ask || !install || !bridge) return { ok: false, summary: 'Rust nodes are written in the desktop app only.' };
    let state: RustState;
    try {
        state = await ask;
    } catch (error) {
        return { ok: false, summary: rustFailed(said(error)) };
    }
    if (state.state === 'installed') return { ok: true, confined: state.confined };
    if (state.state !== 'installing') {
        let answer: RustSaid;
        try {
            answer = await install();
        } catch (error) {
            return { ok: false, summary: rustFailed(said(error)) };
        }
        if (answer === 'no' || answer === 'declined') return { ok: false, summary: RUST_DECLINED };
        if (answer === 'already') return { ok: true, confined: state.confined };
    }
    return waitForInstall(bridge, waitMs);
}

/** How many `write_node` calls wait for the install now: the pill goes once the last stops waiting. */
let waiters = 0;

/** Follow the install to its end, by `waitMs`; the message's pill shows it meanwhile. */
async function waitForInstall(bridge: DesktopBridge, waitMs: number): Promise<RustReady> {
    const end = Date.now() + waitMs;
    let finish: (state: RustState | null) => void = () => {};
    const ended = new Promise<RustState | null>((resolve) => {
        finish = resolve;
    });
    const heard = (state: RustState) => {
        if (state.state === 'installing') useRustWait.setState({ fraction: state.fraction });
        else finish(state);
    };
    waiters += 1;
    if (useRustWait.getState().fraction === null) useRustWait.setState({ fraction: 0 });
    let stop: (() => void) | null = null;
    let done = false;
    const listening = followRust(heard, bridge)?.then((off) => {
        if (done) off();
        else stop = off;
    }, () => {});
    // Asked again now and then: an event missed, or sent before the listening began.
    const look = async () => {
        while (!done && Date.now() < end) {
            try {
                const now = await rustStateFromApp(bridge);
                if (now && !done) heard(now);
            } catch {
                // The next look asks again; the deadline ends it.
            }
            await new Promise((resolve) => setTimeout(resolve, Math.max(0, Math.min(RUST_LOOK_MS, end - Date.now()))));
        }
        finish(null);
    };
    void look();
    let state: RustState | null;
    try {
        state = await ended;
    } finally {
        done = true;
        (stop as (() => void) | null)?.();
        void listening;
        waiters -= 1;
        if (waiters === 0) useRustWait.setState({ fraction: null });
    }
    if (!state) return { ok: false, summary: rustStillInstalling(Math.round(waitMs / 60_000)) };
    if (state.state === 'installed') return { ok: true, confined: state.confined };
    if (state.state === 'failed') return { ok: false, summary: rustFailed(state.sentence) };
    return { ok: false, summary: RUST_CANCELLED };
}
