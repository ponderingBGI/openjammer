import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tokens from '@openjammer/oj-tokens';
import { SettingsPanel } from '../SettingsPanel';
import { useSettingsPanel } from '../settingsOpen';

vi.mock('../KeybindingsPanel', () => ({ KeybindingsPanelSafe: () => null }));
vi.mock('../CoreAudioSettings', () => ({ CoreAudioSettings: () => null }));
vi.mock('../UpdatesPanel', () => ({ UpdatesPanel: () => null }));
vi.mock('../AboutPanel', () => ({ AboutPanel: () => null }));

describe('SettingsPanel theme picker', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('uses radio semantics, keyboard selection, and follows external theme changes', () => {
        const saveTheme = vi.spyOn(tokens, 'saveThemeId');
        render(<SettingsPanel />);

        const group = screen.getByRole('radiogroup', { name: 'Theme' });
        const light = screen.getByRole('radio', { name: 'Light' });
        const dark = screen.getByRole('radio', { name: 'Dark' });
        expect(group).toContainElement(light);
        expect(group).toContainElement(dark);
        expect(light).toHaveAttribute('aria-checked', 'true');
        expect(dark).toHaveAttribute('aria-checked', 'false');

        light.focus();
        fireEvent.keyDown(light, { key: 'ArrowRight' });
        expect(saveTheme).toHaveBeenLastCalledWith('dark');
        expect(dark).toHaveAttribute('aria-checked', 'true');
        expect(dark).toHaveFocus();

        localStorage.setItem('openjammer-theme', 'light');
        act(() => {
            window.dispatchEvent(new CustomEvent('openjammer:theme-change', { detail: 'light' }));
        });
        expect(light).toHaveAttribute('aria-checked', 'true');

        fireEvent.click(dark);
        expect(saveTheme).toHaveBeenLastCalledWith('dark');
        expect(dark).toHaveAttribute('aria-checked', 'true');
    });
});

describe('the theme nobody chose', () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        localStorage.clear();
    });

    it('is the computer\'s, and stays with it until one is chosen', () => {
        const computer = { matches: true, turned: () => {}, addEventListener: (_: string, run: () => void) => { computer.turned = run; } };
        vi.stubGlobal('matchMedia', () => computer);
        localStorage.clear();
        const said = vi.fn();
        window.addEventListener('openjammer:theme-change', said);
        tokens.followComputerTheme();
        expect(tokens.getSavedThemeId()).toBe('dark');

        computer.matches = false;
        computer.turned();
        expect(tokens.getSavedThemeId()).toBe('light');
        expect(said).toHaveBeenCalledTimes(1);

        tokens.saveThemeId('dark');
        said.mockClear();
        computer.turned();
        expect(tokens.getSavedThemeId()).toBe('dark');
        expect(said).not.toHaveBeenCalled();
        window.removeEventListener('openjammer:theme-change', said);
    });
});

describe('the settings beside the canvas', () => {
    beforeEach(() => useSettingsPanel.setState({ open: true, asked: null }));
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    it('are one column with every part in it: no window over the music, no tabs', () => {
        render(<SettingsPanel />);
        const panel = screen.getByRole('region', { name: 'Settings' });
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect([...panel.querySelectorAll('[data-settings-part]')].map((part) => part.getAttribute('aria-label')))
            .toEqual(['Appearance', 'Assistant', 'Audio', 'Shortcuts', 'Updates', 'About']);
    });

    it('close on Escape, which goes no further', () => {
        const beyond = vi.fn();
        window.addEventListener('keydown', beyond);
        render(<SettingsPanel />);
        fireEvent.keyDown(screen.getByRole('region', { name: 'Settings' }), { key: 'Escape' });
        window.removeEventListener('keydown', beyond);
        expect(useSettingsPanel.getState().open).toBe(false);
        expect(beyond).not.toHaveBeenCalled();
    });

    it('take the keys when they open and give them back when they close', () => {
        const before = document.createElement('button');
        document.body.append(before);
        before.focus();
        const { unmount } = render(<SettingsPanel />);
        expect(screen.getByRole('region', { name: 'Settings' }).contains(document.activeElement)).toBe(true);
        unmount();
        expect(document.activeElement).toBe(before);
        before.remove();
    });

    it('go to the part that was asked for, again when it is asked for again', () => {
        const went: (string | undefined)[] = [];
        const scroll = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function gone(this: HTMLElement) { went.push(this.dataset.settingsPart); };
        useSettingsPanel.getState().show('keybindings');
        render(<SettingsPanel />);
        expect(went).toEqual(['keybindings']);
        act(() => useSettingsPanel.getState().show('updates'));
        act(() => useSettingsPanel.getState().show('updates'));
        Element.prototype.scrollIntoView = scroll;
        expect(went).toEqual(['keybindings', 'updates', 'updates']);
    });
});
