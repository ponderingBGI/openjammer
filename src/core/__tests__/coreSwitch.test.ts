/**
 * Which core a page runs: `?core=1` with a door on this computer, the desktop
 * app's engine for the app's page, and the engine in the page for everything
 * else (`?core=web`, a browser page with no `?core=`, and the old `?core=0`
 * or `?core=old`: there is no other engine to ask for).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { inDesktopCore, inWebCore, isDesktopCore, isWebCore, pageEngine, readCoreTarget } from '../coreSwitch';

function at(address: string): void {
    window.history.replaceState(null, '', address);
}

afterEach(() => {
    delete (window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    delete (window as { __TAURI__?: unknown }).__TAURI__;
    at('/');
});

describe('the switch', () => {
    it('runs the engine in the page with no ?core=', () => {
        at('/');
        expect(inWebCore()).toBe(true);
        expect(isWebCore(window.location)).toBe(true);
        expect(inDesktopCore()).toBe(false);
        expect(readCoreTarget(window.location)).toBeNull();
        // Other parts of the address change nothing.
        at('/?plain=1#section');
        expect(inWebCore()).toBe(true);
    });

    it('gives a page that asks for the old engine, or any other word, the engine in the page', () => {
        for (const address of ['/?core=0', '/?core=old', '/?core=2', '/?core=Web', '/?core=']) {
            at(address);
            expect(inWebCore(), address).toBe(true);
            expect(inDesktopCore(), address).toBe(false);
            expect(readCoreTarget(window.location), address).toBeNull();
        }
    });

    it('follows a door with core=1', () => {
        at('/?core=1&engine=127.0.0.1:4000#word');
        expect(inWebCore()).toBe(false);
        expect(inDesktopCore()).toBe(false);
        expect(readCoreTarget(window.location)).toEqual({ url: 'ws://127.0.0.1:4000', word: 'word' });
    });

    it('runs the engine in the page with core=web, which needs no door and is never the desktop app', () => {
        at('/?core=web');
        expect(isWebCore(window.location)).toBe(true);
        expect(inWebCore()).toBe(true);
        // No door is read from the address, whatever it says.
        expect(readCoreTarget({ search: '?core=web&engine=127.0.0.1:4000', hash: '#word' })).toBeNull();
        expect(isDesktopCore({ search: '?core=web&desktop=1' })).toBe(false);
    });

    it('puts the desktop app on its own engine, whatever its page names but a door or the page engine', () => {
        for (const global of ['__TAURI_INTERNALS__', '__TAURI__'] as const) {
            (window as unknown as Record<string, unknown>)[global] = {};
            for (const address of ['/?core=1&desktop=1', '/', '/?core=0', '/?core=old']) {
                at(address);
                expect(inDesktopCore(), `${global} ${address}`).toBe(true);
                expect(inWebCore(), `${global} ${address}`).toBe(false);
            }
            // A door named in the address is that door, not the app's.
            at('/?core=1&engine=127.0.0.1:4000#word');
            expect(inDesktopCore()).toBe(false);
            delete (window as unknown as Record<string, unknown>)[global];
        }
    });

    it('says the engine of every address', () => {
        const browser = { desktopApp: false };
        const app = { desktopApp: true };
        expect(pageEngine({ search: '' }, browser)).toBe('web');
        expect(pageEngine({ search: '' }, app)).toBe('served');
        expect(pageEngine({ search: '?core=web' }, browser)).toBe('web');
        expect(pageEngine({ search: '?core=web' }, app)).toBe('web');
        expect(pageEngine({ search: '?core=old' }, browser)).toBe('web');
        expect(pageEngine({ search: '?core=0' }, browser)).toBe('web');
        expect(pageEngine({ search: '?core=0' }, app)).toBe('served');
        expect(pageEngine({ search: '?core=1&engine=127.0.0.1:1#w' }, browser)).toBe('served');
        expect(pageEngine({ search: '?core=1&desktop=1' }, app)).toBe('served');
        expect(isDesktopCore({ search: '' }, app)).toBe(true);
        expect(isDesktopCore({ search: '' }, browser)).toBe(false);
        expect(isDesktopCore({ search: '?core=1&desktop=1' }, browser)).toBe(true);
    });
});
