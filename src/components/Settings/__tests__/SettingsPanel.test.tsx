import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as tokens from '@openjammer/oj-tokens';
import { SettingsPanel } from '../SettingsPanel';
import { useSettingsPanel } from '../settingsOpen';
import { setInTime, useInTime } from '../../../song/inTime';
import { useKeybindingsStore } from '../../../store/keybindingsStore';
import { CATEGORIES } from '../../../store/setting';

vi.mock('../KeybindingsPanel', () => ({ KeybindingsPanelSafe: () => null }));
vi.mock('../CoreAudioSettings', () => ({ CoreAudioSettings: ({ children }: { children: ReactNode }) => children }));
vi.mock('../../Ask/Who', () => ({ Who: () => null }));
vi.mock('../UpdatesPanel', () => ({ UpdatesPanel: () => null }));
vi.mock('../AboutPanel', () => ({ AboutPanel: () => null }));

describe('SettingsPanel theme picker', () => {
    afterEach(() => {
        cleanup();
        useSettingsPanel.setState({ open: false, asked: null });
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it('uses radio semantics, keyboard selection, and follows external theme changes', () => {
        const saveTheme = vi.spyOn(tokens, 'saveThemeId');
        useSettingsPanel.getState().show('look');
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
    beforeEach(() => {
        useSettingsPanel.setState({ open: true, asked: null });
        setInTime(false);
    });
    afterEach(() => {
        cleanup();
        vi.restoreAllMocks();
    });

    it('begin with a search and the categories: no window over the music, no tabs', () => {
        render(<SettingsPanel />);
        expect(screen.queryByRole('dialog')).toBeNull();
        expect(screen.queryByRole('tablist')).toBeNull();
        expect(screen.getByRole('searchbox')).toHaveFocus();
        expect([...document.querySelectorAll('[data-category] > :first-child')].map((name) => name.textContent)).toEqual(CATEGORIES.map(({ name }) => name));
    });

    it('go into a category and back', () => {
        render(<SettingsPanel />);
        fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'ArrowDown' });
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' });
        expect(document.activeElement).toHaveTextContent('Playing');
        fireEvent.click(document.activeElement!);
        fireEvent.click(screen.getByRole('checkbox', { name: /^Snap to the beat/ }));
        expect(useInTime.getState().on).toBe(true);
        fireEvent.click(screen.getByRole('button', { name: 'All settings' }));
        expect(screen.getByRole('searchbox')).toBeInTheDocument();
        act(() => setInTime(false));
    });

    it('change what is searched for in the row it is found in, and say where it lives', () => {
        render(<SettingsPanel />);
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'quantize' } });
        expect(screen.getByRole('region', { name: 'Playing' })).toBeInTheDocument();
        fireEvent.click(screen.getByRole('checkbox', { name: /^Snap to the beat/ }));
        expect(useInTime.getState().on).toBe(true);
        act(() => setInTime(false));
        fireEvent.keyDown(screen.getByRole('searchbox'), { key: 'Escape' });
        expect(useSettingsPanel.getState().open).toBe(true);
        expect(screen.getByRole('searchbox')).toHaveValue('');
    });

    it('take new keys for a shortcut that was searched for', () => {
        render(<SettingsPanel />);
        fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'undo' } });
        const undo = screen.getByRole('button', { name: /^Undo: / });
        fireEvent.click(undo);
        fireEvent.keyDown(undo, { key: 'j', ctrlKey: true, altKey: true });
        expect(useKeybindingsStore.getState().getBinding('edit.undo')).toEqual({ key: 'j', ctrl: true, alt: true });
        act(() => useKeybindingsStore.getState().resetAllBindings());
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

    it('go to the setting that was asked for, again when it is asked for again', () => {
        const went: (string | undefined)[] = [];
        const scroll = Element.prototype.scrollIntoView;
        Element.prototype.scrollIntoView = function gone(this: HTMLElement) { went.push(this.dataset.setting); };
        useSettingsPanel.getState().show('playing', 'velocity');
        render(<SettingsPanel />);
        expect(went).toEqual(['velocity']);
        act(() => useSettingsPanel.getState().show('look'));
        expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument();
        act(() => useSettingsPanel.getState().show('playing', 'in-time'));
        Element.prototype.scrollIntoView = scroll;
        expect(went).toEqual(['velocity', 'in-time']);
    });
});
