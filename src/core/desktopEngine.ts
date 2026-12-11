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
