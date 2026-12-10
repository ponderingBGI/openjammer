/**
 * The switch onto the core: off by default, `?core=1` with a door on this
 * computer, `?core=web` with the engine in the page.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { _resetCoreModeForTests, inWebCore, isCoreMode, isDesktopCore, isWebCore, readCoreTarget } from '../coreSwitch';

function at(address: string): void {
    window.history.replaceState(null, '', address);
    _resetCoreModeForTests();
}

afterEach(() => at('/'));

describe('the switch', () => {
    it('is off by default and for any other word', () => {
        at('/');
        expect(isCoreMode()).toBe(false);
        at('/?core=2');
        expect(isCoreMode()).toBe(false);
        at('/?core=Web');
        expect(isCoreMode()).toBe(false);
    });

    it('is on with core=1, which names a door', () => {
        at('/?core=1&engine=127.0.0.1:4000#word');
        expect(isCoreMode()).toBe(true);
        expect(inWebCore()).toBe(false);
        expect(readCoreTarget(window.location)).toEqual({ url: 'ws://127.0.0.1:4000', word: 'word' });
    });

    it('is on with core=web, which needs no door and is never the desktop app', () => {
        at('/?core=web');
        expect(isCoreMode()).toBe(true);
        expect(isWebCore(window.location)).toBe(true);
        expect(inWebCore()).toBe(true);
        // No door is read from the address, whatever it says.
        expect(readCoreTarget({ search: '?core=web&engine=127.0.0.1:4000', hash: '#word' })).toBeNull();
        expect(isDesktopCore({ search: '?core=web&desktop=1' })).toBe(false);
    });

    it('is read once: a later change of the address does not flip it', () => {
        at('/?core=web');
        expect(isCoreMode()).toBe(true);
        window.history.replaceState(null, '', '/');
        expect(isCoreMode()).toBe(true);
    });
});
