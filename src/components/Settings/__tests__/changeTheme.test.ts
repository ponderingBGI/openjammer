/** Going dark: from the switch over everything where the browser can, and at once where it cannot. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { applyTheme, getSavedThemeId, getThemeById, themes } from '@openjammer/oj-tokens';
import { changeTheme } from '../changeTheme';

const shown = () => themes.find(({ colors }) => document.documentElement.style.getPropertyValue('--bg-primary') === colors.bgPrimary)?.id;
afterEach(() => {
    vi.unstubAllGlobals();
    delete (document as Partial<Document>).startViewTransition;
    applyTheme(getThemeById('light')!);
    localStorage.clear();
});

describe('another theme', () => {
    it('is put on and kept, and one of no such name changes nothing', () => {
        expect(changeTheme('dark')).toBe(true);
        expect([shown(), getSavedThemeId()]).toEqual(['dark', 'dark']);
        expect(changeTheme('mauve')).toBe(false);
        expect(shown()).toBe('dark');
    });

    it('spreads from the switch, unless less motion is asked for', () => {
        const spread = vi.fn((put: () => void) => { put(); return { ready: Promise.reject(new Error('not seen')) }; });
        Object.assign(document, { startViewTransition: spread });
        vi.stubGlobal('matchMedia', () => ({ matches: false }));
        changeTheme('dark', document.body);
        expect(spread).toHaveBeenCalledOnce();
        expect(shown()).toBe('dark');
        vi.stubGlobal('matchMedia', () => ({ matches: true }));
        changeTheme('light', document.body);
        expect(spread).toHaveBeenCalledOnce();
        expect(shown()).toBe('light');
    });
});
