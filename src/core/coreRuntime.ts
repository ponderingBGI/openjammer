/**
 * What the rest of the interface may know about the core while it runs: the
 * attached binding, the connection's status and the hub that
 * hands faces live output values. Set by `attachCoreGraph`; empty when the switch is off.
 *
 * Types only from the core modules, so components can import this without
 * pulling the session into a bundle that never runs on the core.
 */

import { create } from 'zustand';
import type { CoreStatus } from './CoreSession';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreValueHub } from './coreValues';
import type { DesktopEngineStatus } from './desktopEngine';

export interface CoreRuntimeState {
    binding: CoreGraphBinding | null;
    /** Live output values for faces, delivered once a frame. */
    hub: CoreValueHub | null;
    status: CoreStatus;
    /** Why the status is what it is, when the session said (a refusal, a loss). */
    detail?: string;
    /** The desktop app's engine process (`?core=1&desktop=1` only). */
    engine?: DesktopEngineStatus;
    /** Another project plays, and its page is about to take the place of this one. */
    leaving?: boolean;
}

export const useCoreRuntime = create<CoreRuntimeState>(() => ({ binding: null, hub: null, status: 'idle' }));
