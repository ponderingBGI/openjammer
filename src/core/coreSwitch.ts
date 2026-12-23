/**
 * Which core the interface runs on. There is no other engine: a page either
 * runs the engine in the page or follows one on the computer.
 *
 * `?core=1` puts the page on an engine on the computer and names its
 * WebSocket door: `?core=1&engine=127.0.0.1:41234#<word>`. The word goes after
 * `#`, as in the link `oj canvas` prints, because a browser keeps the fragment
 * to itself (it is never sent to a server or kept in a referrer). The desktop
 * app's page (`?core=1&desktop=1`, or any page of the app naming no door) is
 * handed its door by the app.
 *
 * `?core=web`, and a browser page with no `?core=`, run the engine in the
 * page itself (`web/webCore.ts`): no engine on the computer, no door to name.
 *
 * A leaf module with no imports, so any store can ask it while it is being
 * created, before anything else has loaded.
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

/** The engine a page runs: the one in the page, or one on this computer behind a door. */
export type PageEngine = 'web' | 'served';

/** What decides the default: whether this is the desktop app. */
export interface PageDefaults {
    desktopApp: boolean;
}

/** The desktop app's webview: its globals are there before any script of the page runs. */
function inDesktopApp(): boolean {
    return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
}

const HERE: () => PageDefaults = () => ({ desktopApp: inDesktopApp() });

/**
 * The engine an address runs. `?core=web` is the page's own and `?core=1` one
 * behind a door. With neither, the desktop app's page follows the app's
 * engine and a browser page runs its own. Any other word (`?core=0`, the old
 * `?core=old`) is read as no word at all: there is no other engine to ask for.
 */
export function pageEngine(location: { search: string }, defaults: PageDefaults = HERE()): PageEngine {
    const core = new URLSearchParams(location.search).get('core');
    if (core === 'web') return 'web';
    if (core === '1' || defaults.desktopApp) return 'served';
    return 'web';
}

/** Whether the engine runs in this page rather than behind a door. */
export function isWebCore(location: { search: string }, defaults?: PageDefaults): boolean {
    return pageEngine(location, defaults) === 'web';
}

/** Whether this page runs its own engine, now. */
export function inWebCore(): boolean {
    return typeof window !== 'undefined' && isWebCore(window.location);
}

/**
 * Whether the door comes from the desktop app rather than the address:
 * `?core=1&desktop=1`, the page the app opens, or any page of the app that
 * names no door. The app hands the page the door over IPC
 * (`desktopEngine.ts`), so the word is never in the address.
 */
export function isDesktopCore(location: { search: string }, defaults: PageDefaults = HERE()): boolean {
    const query = new URLSearchParams(location.search);
    const core = query.get('core');
    if (core === '1') return query.get('desktop') === '1';
    return core !== 'web' && defaults.desktopApp;
}

/** Whether this page is the desktop app's page on the core, now. */
export function inDesktopCore(): boolean {
    return typeof window !== 'undefined' && isDesktopCore(window.location);
}
