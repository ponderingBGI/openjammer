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
 * The shapes mirror `src-tauri/src/core_engine/supervisor.rs` (`EngineStatus`).
 */

import type { CoreGraphBinding } from './coreGraph';
import { tauriBridge, type DesktopBridge } from './desktopBridge';
import { useCoreRuntime } from './coreRuntime';
import type { CoreTarget } from './coreSwitch';

/** What the app's engine process is doing (`EngineStatus` in the shell). */
export type DesktopEngineStatus =
    | { state: 'starting'; patch: string; attempt: number }
    | { state: 'running'; patch: string; door: CoreTarget; pid: number; restarts: number }
    | { state: 'restarting'; patch: string; attempt: number; maxAttempts: number; inMs: number; reason: string }
    | { state: 'gave-up'; patch: string; attempts: number; reason: string }
    | { state: 'stopped'; patch: string };

/** The event the app sends each status on. */
export const ENGINE_EVENT = 'core-engine';

export interface DesktopFollowOptions {
    /** Connect the interface to a door (`startCoreMode`). */
    start: (target: CoreTarget) => Promise<CoreGraphBinding>;
    /** Load the page afresh: the app serves another patch. */
    reload?: () => void;
}

/** A handle on the following, for tests and for leaving. */
export interface DesktopFollow {
    /** Stop listening to the app. */
    stop(): void;
    /** The binding once the first door was reached. */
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
    let starting: Promise<void> | null = null;
    /** The door the session talks to (or is being started on). */
    let current: CoreTarget | null = null;
    /** The newest door the app named. */
    let latest: CoreTarget | null = null;
    let stopped = false;

    const follow = () => {
        if (!latest || stopped) return;
        if (!binding) {
            if (starting) return;
            const target = latest;
            current = target;
            starting = options.start(target).then((made) => {
                binding = made;
                starting = null;
                follow();
            }, (error: unknown) => {
                starting = null;
                useCoreRuntime.setState({ status: 'closed', detail: error instanceof Error ? error.message : String(error) });
            });
            return;
        }
        if (current && sameDoor(current, latest)) return;
        current = latest;
        binding.session.retarget(latest).catch(() => {
            // The banner shows what the session says next.
        });
    };

    const apply = (status: DesktopEngineStatus) => {
        if (stopped) return;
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

    const unlisten = await bridge.listen<DesktopEngineStatus>(ENGINE_EVENT, apply);
    try {
        apply(await bridge.invoke<DesktopEngineStatus>('core_engine_status'));
    } catch (error) {
        useCoreRuntime.setState({ status: 'closed', detail: `the app did not say where its engine is: ${error instanceof Error ? error.message : String(error)}` });
    }
    return {
        stop: () => {
            stopped = true;
            unlisten();
        },
        binding: () => binding,
    };
}

/** Ask the app to start its engine again (after it gave up). */
export function restartDesktopEngine(bridge: DesktopBridge | null = tauriBridge()): Promise<void> {
    if (!bridge) return Promise.reject(new Error('not in the desktop app'));
    return bridge.invoke<void>('core_engine_restart');
}
