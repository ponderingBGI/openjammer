/**
 * Where the always-loaded app finds the interface parts that exist only on the
 * core: the status banner, what a core node draws, and the patch's transport
 * the top pill and Space play. They live in the lazy core chunk
 * (`coreMode.ts`); `main.tsx` hands them over here before the first render, so
 * `App`, `NodeWrapper`, `NodeCanvas` and `TransportPillHost` use them without
 * importing them.
 * `null` when the switch is off.
 */

import type { CoreParts } from './coreMode';

let parts: CoreParts | null = null;

/** Hand over the core's parts. Called once, before the first render; `null` only in tests. */
export function provideCoreParts(next: CoreParts | null): void {
    parts = next;
}

/** The core's parts, or `null` when the page does not run on the core. */
export function coreParts(): CoreParts | null {
    return parts;
}
