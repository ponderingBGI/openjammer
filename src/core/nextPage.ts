/**
 * From one song to the next the page is loaded anew, and what was on it stays
 * in sight until the next song is drawn: then that fades in over it. A page
 * that is only on its way shows nothing. `index.html` has the other half, for
 * it must be there before the first paint: it holds the old picture, for three
 * seconds at most, and keeps the keys pressed meanwhile. A browser that cannot hold one loads the page as ever.
 */

import { useCoreRuntime } from './coreRuntime';

interface Held {
    __ojBefore?: { ready: Promise<void>; skipTransition(): void } | undefined;
    __ojKeys?: KeyboardEvent[];
}

/** What was pressed since this page took the place of the one before, while nothing here listened yet. */
export function earlyKeys(): KeyboardEvent[] {
    const keys = (window as Held).__ojKeys ?? [];
    delete (window as Held).__ojKeys;
    return keys;
}

/** The way into the picture that is held, while it is on it, and the longest it is waited for, in milliseconds. */
let way: Promise<void> | null = null;
const LONGEST = 900;

/** The next page takes the place of this one once this is over: a picture taken on the way would stand still there. */
export function nextPageAfter(over: Promise<void>): void {
    way = over;
    void over.then(() => { if (way === over) way = null; });
}

/** Load the page anew, with what is on it now in sight meanwhile. A plain reload keeps no picture. */
export function loadNextPage(): void {
    if (way) void Promise.race([way, new Promise((over) => { setTimeout(over, LONGEST); })]).then(load);
    else load();
}

function load(): void {
    try {
        sessionStorage.setItem('openjammer.next-page', '1');
    } catch {
        // No storage: the page goes empty for a moment.
    }
    const url = new URL(window.location.href);
    // With one it would only be a place in this page.
    url.hash = '';
    window.location.replace(url.href);
}

/** Once the song is drawn, it takes the place of the one before. */
export function showNextPage(): void {
    const held = (window as Held).__ojBefore;
    if (!held) return;
    delete (window as Held).__ojBefore;
    const show = () => requestAnimationFrame(() => requestAnimationFrame(() => {
        // They wait for this in their delay.
        const fades = document.getAnimations().filter(({ effect }) => effect instanceof KeyframeEffect && effect.pseudoElement?.startsWith('::view-transition'));
        for (const fade of fades) fade.currentTime = fade.effect!.getComputedTiming().delay ?? 0;
        if (!fades.length) held.skipTransition();
    }));
    const drawn = () => void held.ready.then(show, () => {});
    const off = useCoreRuntime.subscribe(({ status, binding }) => {
        if (status !== 'live' && status !== 'closed') return;
        off();
        // The cards are there with the patch, the timeline with the song.
        if (status === 'live' && binding) {
            const read = binding.session.on('songRead', () => {
                read();
                drawn();
            });
        }
        // What keeps the song away is to be read.
        else drawn();
    });
}
