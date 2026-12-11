/**
 * The switch that puts the interface on the new core.
 *
 * `?core=1` in the page's address puts it on an engine on the computer and
 * names its WebSocket door: `?core=1&engine=127.0.0.1:41234#<word>`. The word
 * goes after `#`, as in the link `oj canvas` prints, because a browser keeps
 * the fragment to itself (it is never sent to a server or kept in a referrer).
 *
 * `?core=web` runs the engine in the page itself (`web/webCore.ts`): no
 * engine on the computer, no door to name. It is also what a browser page
 * with no `?core=` runs, when the build holds the engine for a page
 * (`__OJ_CORE_WEB_STAGED__`, set by `vite.config.ts` when `public/core-web`
 * was staged). A build without it, the desktop app, `?core=old` and any
 * other word run the old engine.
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

/** The engine a page runs: the old one, the one in the page, or one behind a door. */
export type PageEngine = 'old' | 'web' | 'served';

/** What decides the default: whether the build holds the engine for a page, and whether this is the desktop app. */
export interface PageDefaults {
    staged: boolean;
    desktopApp: boolean;
}

function stagedInBuild(): boolean {
    return typeof __OJ_CORE_WEB_STAGED__ === 'boolean' && __OJ_CORE_WEB_STAGED__;
}

/** The desktop app's webview: its globals are there before any script of the page runs. */
function inDesktopApp(): boolean {
    return typeof window !== 'undefined' && ('__TAURI_INTERNALS__' in window || '__TAURI__' in window);
}

/** The engine an address runs. With no `?core=`: the page's own in a browser, when the build holds it. */
export function pageEngine(location: { search: string }, defaults: PageDefaults = { staged: stagedInBuild(), desktopApp: inDesktopApp() }): PageEngine {
    const core = new URLSearchParams(location.search).get('core');
    if (core === '1') return 'served';
    if (core === 'web') return 'web';
    if (core === null && defaults.staged && !defaults.desktopApp) return 'web';
    return 'old';
}

/** Whether the engine runs in this page (`?core=web`, or the default) rather than behind a door. */
export function isWebCore(location: { search: string }, defaults?: PageDefaults): boolean {
    return pageEngine(location, defaults) === 'web';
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
        cached = typeof window !== 'undefined' && pageEngine(window.location) !== 'old';
    }
    return cached;
}

/** Test-only: forget the cached switch. */
export function _resetCoreModeForTests(value?: boolean): void {
    cached = value;
}
