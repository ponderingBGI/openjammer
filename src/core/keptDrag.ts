/**
 * A sound that is dragged while it is still being kept: a drag says at once
 * what it holds (`BLOB_DRAG_TYPE`), and the file is there a moment later.
 */

import type { KeptPast } from './CoreSession';

const COMING = 'coming:';
const coming = new Map<string, Promise<KeptPast | null>>();

/** What a drag carries in place of the sound. */
export function carryKept(kept: Promise<KeptPast | null>): string {
    const carried = `${COMING}${coming.size + 1}`;
    coming.set(carried, kept);
    return carried;
}

/** Whether what a drag carried is a sound that is still being kept. */
export const isComing = (carried: string): boolean => carried.startsWith(COMING);

/** Use the sound a drag carried: at once when it is there, else as soon as it is. `lost` runs when it could not be kept. */
export function whenKept(carried: string, use: (constant: string) => void, lost?: () => void): void {
    if (!isComing(carried)) return use(carried);
    void coming.get(carried)?.then((kept) => (kept ? use(kept.constant) : lost?.()));
}

/** The same for who waits: rejects when it could not be kept. */
export const onceKept = (carried: string): Promise<string> =>
    new Promise((resolve, reject) => { whenKept(carried, resolve, () => reject(new Error('the sound could not be kept'))); });
