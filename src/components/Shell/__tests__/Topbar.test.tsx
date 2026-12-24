import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useWebProject } from '../../../core/web/webProjectStore';
import { useUiViewStore } from '../../../store/uiViewStore';


const { Topbar } = await import('../Topbar');

/*
 * The topbar is the one piece of fixed chrome, and it sits between the player and
 * the two meanings of `Tab`: switch surface from the stage, walk the controls from
 * a control. That only holds if a CLICK does not silently park focus on chrome —
 * which is exactly what left `bootApp`'s "click Play, then press Tab" broken in
 * the lane's first attempt at this.
 */
describe('Topbar chrome focus', () => {
    it('hands focus back to the stage after a pointer activation', () => {
        render(<Topbar />);
        const settings = screen.getByRole('button', { name: 'Settings' });
        settings.focus();
        expect(document.activeElement).toBe(settings);

        fireEvent.click(settings, { detail: 1 });

        expect(document.activeElement).toBe(document.body);
    });

    it('keeps focus when a control is activated from the keyboard', () => {
        render(<Topbar />);
        const settings = screen.getByRole('button', { name: 'Settings' });
        settings.focus();

        fireEvent.click(settings, { detail: 0 });

        expect(document.activeElement).toBe(settings);
    });

    it('steps back to all the songs from the name of the app, where songs are kept', () => {
        render(<Topbar />);
        const name = screen.getByRole('button', { name: 'OpenJammer' });
        fireEvent.click(name, { detail: 1 });
        expect(useUiViewStore.getState().surface).toBe('canvas');

        window.history.replaceState(null, '', '/?core=web');
        useWebProject.setState({ actions: {} as never });
        fireEvent.click(name, { detail: 1 });
        expect(useUiViewStore.getState().surface).toBe('songs');

        useUiViewStore.getState().setSurface('canvas');
        useWebProject.setState({ actions: null });
        window.history.replaceState(null, '', '/');
    });
});
