/**
 * The desktop app's half of the core switch (`?core=1&desktop=1`).
 *
 * In the browser a person hands the page the engine's door in the address. On
 * the desktop the app starts `oj serve` itself and hands the door over IPC: the
 * `core_engine_status` command says where the engine is now, and the
 * `core-engine` event says every change, including the new door after the app
 * started a crashed engine again (each start makes a new word, and may take a
 * new port). The page follows: it connects once the engine serves, retargets
 * its session to each new door, and loads afresh when the app serves another
 * patch. The word never goes into the address.
 *
 * The shapes mirror `src-tauri/src/core_engine/supervisor.rs` (`EngineStatus`,
 * sent as `Stamped`: with `seq`, which counts up with each change, so a status
 * that arrives late, as an event or as the answer to asking, is not applied
 * over a newer one).
 */

import type { CoreGraphBinding } from './coreGraph';
import { tauriBridge, type DesktopBridge } from './desktopBridge';
import { useCoreRuntime } from './coreRuntime';
import { setAllowWorker, type AllowSaid } from './corePictures';
import { useCoreRemote } from './coreRemoteStore';
import type { CoreTarget } from './coreSwitch';

/** What the app's engine process is doing (`EngineStatus` in the shell). */
export type DesktopEngineStatus =
    | { state: 'starting'; patch: string; attempt: number }
    | { state: 'running'; patch: string; door: CoreTarget; pid: number; restarts: number; safe?: boolean }
    | { state: 'restarting'; patch: string; attempt: number; maxAttempts: number; inMs: number; reason: string }
    | { state: 'gave-up'; patch: string; attempts: number; reason: string; safe?: boolean }
    | { state: 'stopped'; patch: string }
    /** The app has no engine program to start; `patch` is empty. */
    | { state: 'missing'; patch: string; reason: string };

/** A status as the app sends it: with its place in the order of changes. */
export type StampedEngineStatus = DesktopEngineStatus & { seq?: number };

/** The event the app sends each status on. */
export const ENGINE_EVENT = 'core-engine';

/** What the page says when the app was started without its engine (`OPENJAMMER_CORE=0`, `--no-core`). */
export const NO_ENGINE_STARTED = 'the app was started without its engine: quit it and start it again without OPENJAMMER_CORE=0 or --no-core';

export interface DesktopFollowOptions {
    /**
     * Attach the interface to a door and start connecting in the background
     * (`openCoreMode`); the binding is needed at once, so a newer door can
     * retarget a first conversation that never finished.
     */
    open: (target: CoreTarget) => CoreGraphBinding;
    /** Load the page afresh: the app serves another patch. */
    reload?: () => void;
}

/** A handle on the following, for tests and for leaving. */
export interface DesktopFollow {
    /** Stop listening to the app. */
    stop(): void;
    /** The binding once the first door was named. */
    binding(): CoreGraphBinding | null;
}

/**
 * Let the cards allow a generator through the app: the app asks the person in
 * the system's own dialog (`core_allow_worker`), never on the page.
 */
export function allowWorkersThroughApp(bridge: DesktopBridge): void {
    setAllowWorker((kind, patch) => bridge.invoke<AllowSaid>('core_allow_worker', { kind, patch }));
}

/**
 * Ask the app to allow a written kind (`made.<name>`) beside the patch its
 * engine serves, in the system's own dialog (`core_allow_written`): the page
 * names only the kind. Resolves as allowing a worker does: `'yes'`, `'already'`
 * (no dialog) or `'no'`; rejects with the app's sentence (not a written kind,
 * a changed version, the locked trust mode). Null outside the desktop app.
 */
export type AllowWritten = (kind: string) => Promise<AllowSaid>;

export function allowWrittenFromApp(bridge: DesktopBridge | null = tauriBridge()): AllowWritten | null {
    if (!bridge) return null;
    return (kind) => bridge.invoke<AllowSaid>('core_allow_written', { kind });
}

/** What a written kind's source is written in: `kind.sig` (`sig`) or `kind.rs` (`rust`). */
export type KindLanguage = 'sig' | 'rust';

/**
 * Ask the app to write a written kind beside the patch its engine serves
 * (`core_write_kind`): `ports` is its `kind.oj`, `source` its `kind.sig`, or
 * its `kind.rs` when `language` is `rust`. A kind's language is never
 * changed: writing a `kind.sig` kind as Rust (or the other way) is refused
 * whole, and nothing changes. The
 * app chooses the folder (`<patch folder>/kinds/<kind>/`); the page names no
 * path. Resolves once both files are written, and allows nothing: the engine
 * reads the kind by itself, says a compile error as its `problem` line, and
 * runs it only once this version is allowed. One write at a time: a second
 * waits for the first. Null outside the desktop app.
 *
 * Rejects with one plain sentence. What is then on disk:
 * - `kind.oj could not be written: …`: the new source beside the old
 *   `kind.oj` (in a new folder, the new source alone, not yet a kind to
 *   the engine). That pair runs only if the person allowed that exact
 *   version before; writing both again puts it right.
 * - any other sentence: nothing changed. Old files are as they were, and a
 *   `kinds` or `kinds/<kind>` folder this write made is taken away again
 *   (only while empty, so never with another's file in it).
 * - either way, when taking something away fails too: a leftover
 *   `.kind.*.part` file in the kind's folder (the next write ignores it), or
 *   the empty folder this write made.
 */
export type WriteKind = (kind: string, ports: string, source: string, language?: KindLanguage) => Promise<void>;

export function writeKindFromApp(bridge: DesktopBridge | null = tauriBridge()): WriteKind | null {
    if (!bridge) return null;
    return (kind, ports, source, language = 'sig') => bridge.invoke<void>('core_write_kind', { kind, ports, source, language });
}

/** A written kind's two texts, as the app read them: its `kind.oj` and its source, in `language`. */
export interface KindText {
    ports: string;
    source: string;
    language: KindLanguage;
}

/**
 * Ask the app for a written kind's two files beside the patch its engine
 * serves (`core_read_kind`), for its source view: the page names only the
 * kind, never a path. Rejects with the app's sentence (not a written kind,
 * none of that name, a link, over 64 KiB). Null outside the desktop app.
 */
export type ReadKind = (kind: string) => Promise<KindText>;

export function readKindFromApp(bridge: DesktopBridge | null = tauriBridge()): ReadKind | null {
    if (!bridge) return null;
    return (kind) => bridge.invoke<KindText>('core_read_kind', { kind });
}

/**
 * The Rust compiler the app installs in its own folder, for nodes the
 * assistant writes in Rust (`RustState` in `src-tauri/src/core_engine/rust.rs`).
 * `failed` says the last install's sentence; nothing of it is left on disk.
 * `confined`: whether the engine fences in the compiler on this system, as the
 * engine itself says (a Linux kernel that can enforce its limits); elsewhere
 * it does not yet, and the install dialog says so.
 */
export type RustState = (
    | { state: 'absent' }
    | { state: 'installing'; fraction: number }
    | { state: 'installed'; version: string; bytes: number }
    | { state: 'failed'; sentence: string }
) & { confined: boolean };

/**
 * What came of asking to install or remove: `yes` (the person said yes in the
 * system's dialog; the install runs, and says how it goes as `core-rust-progress`
 * events), `already` (installed already, or nothing to remove: no dialog), `no`,
 * or `declined` (the person said no before; no dialog until they start it from
 * Settings).
 */
export type RustSaid = 'yes' | 'already' | 'no' | 'declined';

/** The event the app sends each `RustState` on. */
export const RUST_EVENT = 'core-rust-progress';

/** What the assistant's install says while the patch is linked with another person's. */
export const RUST_OVER_LINK = 'Rust is not installed while this patch is linked with another person\'s.';

/** The app's Rust as it is now. Null outside the desktop app. */
export function rustStateFromApp(bridge: DesktopBridge | null = tauriBridge()): Promise<RustState> | null {
    return bridge ? bridge.invoke<RustState>('core_rust_state') : null;
}

/** Follow every change of the app's Rust; resolves to the way to stop. Null outside the desktop app. */
export function followRust(handler: (state: RustState) => void, bridge: DesktopBridge | null = tauriBridge()): Promise<() => void> | null {
    return bridge ? bridge.listen<RustState>(RUST_EVENT, handler) : null;
}

/**
 * The install the assistant asks for (`core_rust_install`): the app asks the
 * person in the system's own dialog, with its own words. After a no it answers
 * `declined` with no dialog. Refused while the patch is linked with another
 * person's, as writing a node is. The only install an assistant tool may be
 * given: Settings uses `installRustFromSettings`, which the assistant's tools
 * never reach. Null outside the desktop app.
 */
export function installRustFromApp(
    bridge: DesktopBridge | null = tauriBridge(),
    linked: () => boolean = () => useCoreRemote.getState().status !== 'off',
): (() => Promise<RustSaid>) | null {
    if (!bridge) return null;
    return () => (linked() ? Promise.reject(new Error(RUST_OVER_LINK)) : bridge.invoke<RustSaid>('core_rust_install'));
}

/**
 * The install the person starts in Settings (`core_rust_install_from_settings`):
 * the dialog is shown even after an earlier no. For the Settings row only.
 */
export function installRustFromSettings(bridge: DesktopBridge | null = tauriBridge()): Promise<RustSaid> {
    if (!bridge) return Promise.reject(new Error('Rust is installed this way in the desktop app only'));
    return bridge.invoke<RustSaid>('core_rust_install_from_settings');
}

/**
 * What came of a cancel: `cancelled` (it is never put in place, and what it
 * made is removed), `too-late` (it is being put in place already and ends
 * installed; Remove takes it away) or `nothing` (no install runs).
 */
export type RustCancel = 'cancelled' | 'too-late' | 'nothing';

/** Stop the install under way; the app removes what it made, unless it is too late. */
export function cancelRustInstall(bridge: DesktopBridge | null = tauriBridge()): Promise<RustCancel> {
    if (!bridge) return Promise.reject(new Error('Rust is installed this way in the desktop app only'));
    return bridge.invoke<RustCancel>('core_rust_cancel');
}

/** Remove the app's Rust, once the person confirmed it in the system's dialog. For Settings. */
export function removeRustFromApp(bridge: DesktopBridge | null = tauriBridge()): Promise<RustSaid> {
    if (!bridge) return Promise.reject(new Error('Rust is installed this way in the desktop app only'));
    return bridge.invoke<RustSaid>('core_rust_remove');
}

const sameDoor = (a: CoreTarget, b: CoreTarget) => a.url === b.url && a.word === b.word;

/**
 * Follow the app's engine: show its state, connect on the first door, retarget
 * to every new one, and reload when the patch changes.
 */
export async function followDesktopEngine(bridge: DesktopBridge, options: DesktopFollowOptions): Promise<DesktopFollow> {
    const reload = options.reload ?? (() => window.location.reload());
    let patch: string | undefined;
    let binding: CoreGraphBinding | null = null;
    /** The newest status applied. */
    let seq = -1;
    /** The door the session talks to (or is being started on). */
    let current: CoreTarget | null = null;
    /** The newest door the app named. */
    let latest: CoreTarget | null = null;
    let stopped = false;

    const follow = () => {
        if (!latest || stopped) return;
        if (!binding) {
            current = latest;
            try {
                binding = options.open(latest);
            } catch (error) {
                useCoreRuntime.setState({ status: 'closed', detail: error instanceof Error ? error.message : String(error) });
            }
            return;
        }
        if (current && sameDoor(current, latest)) return;
        current = latest;
        binding.session.retarget(latest).catch(() => {
            // The banner shows what the session says next.
        });
    };

    const apply = (stamped: StampedEngineStatus) => {
        if (stopped) return;
        if (stamped.seq !== undefined) {
            if (stamped.seq <= seq) return;
            seq = stamped.seq;
        }
        const { seq: _seq, ...rest } = stamped;
        const status = rest as DesktopEngineStatus;
        useCoreRuntime.setState({ engine: status });
        if (patch !== undefined && status.patch && status.patch !== patch) {
            // Another patch: a fresh page, with its own history.
            stopped = true;
            reload();
            return;
        }
        if (status.patch) patch = status.patch;
        if (status.state !== 'running') return;
        latest = status.door;
        follow();
    };

    const unlisten = await bridge.listen<StampedEngineStatus>(ENGINE_EVENT, apply);
    try {
        apply(await bridge.invoke<StampedEngineStatus>('core_engine_status'));
    } catch (error) {
        const why = error instanceof Error ? error.message : String(error);
        // An app started with `OPENJAMMER_CORE=0` or `--no-core` runs no engine for its page,
        // and there is no other engine a page can run on.
        const detail = /not managed/i.test(why)
            ? NO_ENGINE_STARTED
            : `the app did not say where its engine is: ${why}`;
        useCoreRuntime.setState({ status: 'closed', detail });
    }
    return {
        stop: () => {
            stopped = true;
            unlisten();
        },
        binding: () => binding,
    };
}

/**
 * Ask the app to start its engine again (after it gave up, or to leave Safe
 * Mode). With `safe`, in Safe Mode: the app starts `oj serve --safe`, which
 * starts no plugin host and no worker program. The page names nothing else.
 */
export function restartDesktopEngine(bridge: DesktopBridge | null = tauriBridge(), safe = false): Promise<void> {
    if (!bridge) return Promise.reject(new Error('not in the desktop app'));
    return safe ? bridge.invoke<void>('core_engine_restart', { safe: true }) : bridge.invoke<void>('core_engine_restart');
}
