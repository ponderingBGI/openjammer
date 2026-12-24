/** The desktop app hears the canvas's colour at the start and whenever the theme changes. */

import { afterEach, expect, it, vi } from 'vitest';
import { saveThemeId } from '@openjammer/oj-tokens';
import type { DesktopBridge } from '../desktopBridge';
import { keepWindowPaper } from '../windowPaper';

afterEach(() => localStorage.clear());

it('says the colour of the canvas now, and again with another theme', () => {
    const invoke = vi.fn(async () => undefined);
    saveThemeId('dark');
    keepWindowPaper({ invoke, listen: vi.fn() } as unknown as DesktopBridge);
    saveThemeId('light');
    expect(invoke.mock.calls).toEqual([['window_paper', { colour: '#161510' }], ['window_paper', { colour: '#F4F3F0' }]]);
});
