/**
 * The projects of this computer that were taken off the songs of the desktop
 * app. Each is a folder of the person's own, so nothing of it is deleted: only
 * its sheet is gone, until it is brought back or its folder is opened again.
 */

import { create } from 'zustand';

const KEPT = 'openjammer:projects-put-away';

export interface PutAway { id: string; name: string }

function read(): PutAway[] {
    try {
        const kept: unknown = JSON.parse(localStorage.getItem(KEPT) ?? '[]');
        return Array.isArray(kept) ? kept.filter((one): one is PutAway => typeof one?.id === 'string' && typeof one.name === 'string') : [];
    } catch {
        return [];
    }
}

/** The last one put away first. */
export const usePutAway = create<{ away: PutAway[] }>(() => ({ away: read() }));

usePutAway.subscribe(({ away }) => {
    try {
        localStorage.setItem(KEPT, JSON.stringify(away));
    } catch {
        // No storage: it is off the songs until the app closes.
    }
});

export function takeBack(id: string): void {
    usePutAway.setState(({ away }) => (away.some((one) => one.id === id) ? { away: away.filter((one) => one.id !== id) } : {}));
}

export function putAway({ id, name }: PutAway): void {
    takeBack(id);
    usePutAway.setState(({ away }) => ({ away: [{ id, name }, ...away] }));
}
