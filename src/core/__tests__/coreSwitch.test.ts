/**
 * The switch onto the core: `?core=1` with a door on this computer,
 * `?core=web` with the engine in the page, which is also what a browser page
 * with no `?core=` runs when the build holds that engine. `?core=old`, a build
 * without the engine and the desktop app run the old engine.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { _resetCoreModeForTests, inDesktopCore, inWebCore, isCoreMode, isDesktopCore, isWebCore, pageEngine, readCoreTarget } from '../coreSwitch';

function at(address: string): void {
    window.history.replaceState(null, '', address);
    _resetCoreModeForTests();
}

/** A build that staged the engine for a page (`vite.config.ts` defines it). */
function built(staged: boolean): void {
    vi.stubGlobal('__OJ_CORE_WEB_STAGED__', staged);
}

afterEach(() => {
    vi.unstubAllGlobals();
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as { __TAURI__?: unknown }).__TAURI__;
    at('/');
});

describe('the switch', () => {
    it('is off with no ?core= when the build does not hold the engine for a page, and under vitest', () => {
        at('/');
        expect(isCoreMode()).toBe(false);
        built(false);
        at('/');
        expect(isCoreMode()).toBe(false);
        expect(inWebCore()).toBe(false);
    });

    it('runs the engine in the page with no ?core= when the build holds it', () => {
        built(true);
        at('/');
        expect(isCoreMode()).toBe(true);
        expect(inWebCore()).toBe(true);
        expect(isWebCore(window.location)).toBe(true);
        expect(inDesktopCore()).toBe(false);
        expect(readCoreTarget(window.location)).toBeNull();
        // Other parts of the address change nothing.
        at('/?plain=1#section');
        expect(inWebCore()).toBe(true);
    });

    it('goes back to the old engine with ?core=old, and for any other word', () => {
        built(true);
        for (const address of ['/?core=old', '/?core=2', '/?core=Web', '/?core=']) {
            at(address);
            expect(isCoreMode(), address).toBe(false);
            expect(inWebCore(), address).toBe(false);
        }
    });

    it('is on with core=1, which names a door, whether the build holds the page engine or not', () => {
        for (const staged of [false, true]) {
            built(staged);
            at('/?core=1&engine=127.0.0.1:4000#word');
            expect(isCoreMode()).toBe(true);
            expect(inWebCore()).toBe(false);
            expect(readCoreTarget(window.location)).toEqual({ url: 'ws://127.0.0.1:4000', word: 'word' });
        }
    });

    it('is on with core=web, which needs no door and is never the desktop app', () => {
        for (const staged of [false, true]) {
            built(staged);
            at('/?core=web');
            expect(isCoreMode()).toBe(true);
            expect(isWebCore(window.location)).toBe(true);
            expect(inWebCore()).toBe(true);
        }
        // No door is read from the address, whatever it says.
        expect(readCoreTarget({ search: '?core=web&engine=127.0.0.1:4000', hash: '#word' })).toBeNull();
        expect(isDesktopCore({ search: '?core=web&desktop=1' })).toBe(false);
    });

    it('keeps the desktop app on the old engine by default, and on its door with ?core=1&desktop=1', () => {
        built(true);
        for (const global of ['__TAURI_INTERNALS__', '__TAURI__'] as const) {
            (window as unknown as Record<string, unknown>)[global] = {};
            at('/');
            expect(isCoreMode(), global).toBe(false);
            at('/?core=1&desktop=1');
            expect(isCoreMode()).toBe(true);
            expect(inDesktopCore()).toBe(true);
            expect(inWebCore()).toBe(false);
            delete (window as unknown as Record<string, unknown>)[global];
        }
    });

    it('says the engine of every address', () => {
        const browser = { staged: true, desktopApp: false };
        const noEngine = { staged: false, desktopApp: false };
        const app = { staged: true, desktopApp: true };
        expect(pageEngine({ search: '' }, browser)).toBe('web');
        expect(pageEngine({ search: '' }, noEngine)).toBe('old');
        expect(pageEngine({ search: '' }, app)).toBe('old');
        expect(pageEngine({ search: '?core=web' }, noEngine)).toBe('web');
        expect(pageEngine({ search: '?core=old' }, browser)).toBe('old');
        expect(pageEngine({ search: '?core=1&engine=127.0.0.1:1#w' }, browser)).toBe('served');
        expect(pageEngine({ search: '?core=1&desktop=1' }, app)).toBe('served');
    });

    it('is read once: a later change of the address does not flip it', () => {
        at('/?core=web');
        expect(isCoreMode()).toBe(true);
        window.history.replaceState(null, '', '/');
        expect(isCoreMode()).toBe(true);
        built(true);
        at('/?core=old');
        expect(isCoreMode()).toBe(false);
        window.history.replaceState(null, '', '/');
        expect(isCoreMode()).toBe(false);
    });
});
