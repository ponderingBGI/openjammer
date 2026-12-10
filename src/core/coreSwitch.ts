/**
 * The switch that puts the interface on the new core.
 *
 * Off by default. On with `?core=1` in the page's address, which also names the
 * engine's WebSocket door: `?core=1&engine=127.0.0.1:41234#<word>`. The word
 * goes after `#`, as in the link `oj canvas` prints, because a browser keeps
 * the fragment to itself (it is never sent to a server or kept in a referrer).
 *
 * `?core=web` runs the engine in the page itself (`web/webCore.ts`): no
 * engine on the computer, no door to name.
 *
 * A leaf module with no imports, so the graph store can ask it while it is
 * being created, before anything else has loaded.
 */

/** Where the engine is and the word to greet it with. */
export interface CoreTarget {
    url: string;
    word: string;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);

/**
 * Read the switch from an address. `null` when the switch is off. Throws with a
 * reason a person reads when the switch is on but the door is not usable.
 */
export function readCoreTarget(location: { search: string; hash: string }): CoreTarget | null {
    const query = new URLSearchParams(location.search);
    if (query.get('core') !== '1') return null;
    const engine = query.get('engine') ?? '';
    if (!engine) throw new Error('core=1 needs engine=<address of the WebSocket door> (from <patch>.ws)');
    const url = new URL(/^wss?:\/\//.test(engine) ? engine : `ws://${engine}`);
    if (url.protocol !== 'ws:' || !LOOPBACK.has(url.hostname)) {
        throw new Error(`the engine listens on this computer only: ${engine} is not a ws:// address of 127.0.0.1 or localhost`);
    }
    const word = decodeURIComponent(location.hash.replace(/^#/, ''));
    if (!word) throw new Error('core=1 needs the word of the door after # in the address');
    return { url: `ws://${url.host}`, word };
}

/** Whether the engine runs in this page (`?core=web`) rather than behind a door. */
export function isWebCore(location: { search: string }): boolean {
    return new URLSearchParams(location.search).get('core') === 'web';
}

/** Whether this page runs its own engine, now. */
export function inWebCore(): boolean {
    return isCoreMode() && typeof window !== 'undefined' && isWebCore(window.location);
}

/**
 * Whether the door comes from the desktop app rather than the address:
 * `?core=1&desktop=1`, the page the app opens in core mode. The app hands the
 * page the door over IPC (`desktopEngine.ts`), so the word is never in the address.
 */
export function isDesktopCore(location: { search: string }): boolean {
    const query = new URLSearchParams(location.search);
    return query.get('core') === '1' && query.get('desktop') === '1';
}

/** Whether this page is the desktop app's page on the core, now. */
export function inDesktopCore(): boolean {
    return isCoreMode() && typeof window !== 'undefined' && isDesktopCore(window.location);
}

let cached: boolean | undefined;

/** Whether this page runs on the new core. Read once: the switch never flips while the page lives. */
export function isCoreMode(): boolean {
    if (cached === undefined) {
        const core = typeof window === 'undefined' ? null : new URLSearchParams(window.location.search).get('core');
        cached = core === '1' || core === 'web';
    }
    return cached;
}

/** Test-only: forget the cached switch. */
export function _resetCoreModeForTests(value?: boolean): void {
    cached = value;
}
