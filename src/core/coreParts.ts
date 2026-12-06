/**
 * Where the always-loaded app finds the interface parts that exist only on the
 * core: the status banner and what a core node draws. They live in the lazy
 * core chunk (`coreMode.ts`); `main.tsx` hands them over here before the first
 * render, so `App` and `NodeWrapper` show them without importing them.
 * `null` when the switch is off.
 */

import type { CoreParts } from './coreMode';

let parts: CoreParts | null = null;

/** Hand over the core's parts. Called once, before the first render. */
export function provideCoreParts(next: CoreParts): void {
    parts = next;
}

/** The core's parts, or `null` when the page does not run on the core. */
export function coreParts(): CoreParts | null {
    return parts;
}
