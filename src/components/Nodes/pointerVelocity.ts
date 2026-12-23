import type { PointerEvent as ReactPointerEvent } from 'react';
import { KEY_VELOCITY } from '../../core/coreKeys';

/** How hard a pointer plays a key: lower on the key is louder, as on a pad, the only touch a pointer has. */
export function pointerVelocity(event: ReactPointerEvent): number {
    const box = (event.currentTarget as Element).getBoundingClientRect();
    const depth = box.height > 0 ? (event.clientY - box.top) / box.height : 0.8;
    return Math.max(0.2, Math.min(1, 0.3 + depth * 0.7)) || KEY_VELOCITY;
}
