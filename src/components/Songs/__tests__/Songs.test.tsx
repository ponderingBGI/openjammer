/** All the songs, one step back: which sheets there are, and what a press on one does. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Songs from '../Songs';
import { attachStage } from '../deskFlight';
import { useWebProject, type WebProjectActions } from '../../../core/web/webProjectStore';
import { useKeymapArbiter } from '../../../keymap/useKeymap';
import { useUiViewStore } from '../../../store/uiViewStore';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

const open = vi.fn(async (_id: string) => {});
const rename = vi.fn(async (_name: string) => {});
const gone = vi.fn();
let stage: HTMLElement;

beforeEach(() => {
    window.history.replaceState(null, '', '/?core=web');
    // The way into a sheet is there at once.
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), addEventListener: () => {}, removeEventListener: () => {} }));
    stage = document.createElement('div');
    attachStage(stage);
    useWebProject.setState({
        name: 'Night drive',
        recent: [{ id: 'a', name: 'Rain' }, { id: 'b', name: 'Harbour' }] as never,
        examples: ['start', 'beat'] as never,
        actions: { open, rename, create: vi.fn(async () => {}), createFrom: vi.fn(async () => {}), look: async () => null, lookAtExample: async () => null } as unknown as WebProjectActions,
    });
    useUiViewStore.getState().setSurface('songs');
});

afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    useWebProject.setState({ name: '', recent: [], examples: [], actions: null });
    useUiViewStore.getState().setSurface('canvas');
    window.history.replaceState(null, '', '/');
});

function Keymap() {
    useKeymapArbiter();
    return null;
}

const sheets = () => screen.getAllByRole('button').filter((button) => button.classList.contains('song-sheet')).map((sheet) => sheet.getAttribute('aria-label'));

describe('the songs', () => {
    it('lie with the open one first, and what another can begin from at the foot', () => {
        render(<Songs open onGone={gone} />);
        expect(sheets()).toEqual(['Night drive', 'Rain', 'Harbour', 'New', 'Beat']);
        expect(screen.getByRole('button', { name: 'Night drive', current: true })).toHaveFocus();
        expect(stage.dataset.away).toBe('');
    });

    it('open where they are pressed, once', async () => {
        render(<Songs open onGone={gone} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Harbour' })); });
        fireEvent.click(screen.getByRole('button', { name: 'Rain' }));
        expect(open.mock.calls).toEqual([['b']]);
        expect(gone).not.toHaveBeenCalled();
    });

    it('stay where they are when one does not open', async () => {
        open.mockRejectedValueOnce(new Error('it is gone'));
        render(<Songs open onGone={gone} />);
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Harbour' })); });
        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Rain' })); });
        expect(open.mock.calls).toEqual([['b'], ['a']]);
    });

    it('go away when the open one is pressed, and the app is as large as before', () => {
        const { rerender, unmount } = render(<Songs open onGone={gone} />);
        fireEvent.click(screen.getByRole('button', { name: 'Night drive', current: true }));
        expect(useUiViewStore.getState().surface).toBe('canvas');
        rerender(<Songs open={false} onGone={gone} />);
        expect(gone).toHaveBeenCalledTimes(1);
        unmount();
        expect([stage.dataset.away, stage.style.transform]).toEqual([undefined, '']);
        expect(open).not.toHaveBeenCalled();
    });

    it('give the open one another name in its place', () => {
        render(<Songs open onGone={gone} />);
        fireEvent.click(screen.getByText('Night drive'));
        const name = screen.getByRole('textbox', { name: 'Name of the song' });
        fireEvent.change(name, { target: { value: 'Dawn' } });
        fireEvent.keyDown(name, { key: 'Escape' });
        expect(rename).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText('Night drive'));
        fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Dawn' } });
        fireEvent.submit(screen.getByRole('textbox').closest('form')!);
        expect(rename).toHaveBeenCalledWith('Dawn');
        expect(useUiViewStore.getState().surface).toBe('songs');
    });

    describe('thrown off the table', () => {
        const kept = [{ id: 'a', name: 'Rain' }, { id: 'b', name: 'Harbour' }];
        const throwAway = vi.fn(async (id: string) => useWebProject.setState(({ recent, thrown }) => ({ recent: recent.filter((one) => one.id !== id), thrown: [kept.find((one) => one.id === id)!, ...thrown] })));
        const bringBack = vi.fn(async (id: string) => useWebProject.setState(({ recent, thrown }) => ({ recent: [...recent, kept.find((one) => one.id === id)!], thrown: thrown.filter((one) => one.id !== id) })));
        const lying = () => [...document.querySelectorAll('.songs__all button:is(.song-sheet, .song-empty)')].map((one) => one.getAttribute('aria-label'));
        const at = (x: number, y: number, timeStamp: number) => ({ pointerId: 1, button: 0, clientX: x, clientY: y, timeStamp });
        /** A pointer event whose time is said: how fast a hand is depends on it. */
        const point = (on: Element | Window, type: string, { timeStamp, ...init }: ReturnType<typeof at>) => {
            const event = new PointerEvent(type, { bubbles: true, ...init });
            Object.defineProperty(event, 'timeStamp', { value: timeStamp });
            act(() => { on.dispatchEvent(event); });
        };
        beforeEach(() => {
            useWebProject.setState({ thrown: [], actions: { ...useWebProject.getState().actions!, throwAway, bringBack } });
        });

        it('leave their place, where a press brings them back', async () => {
            render(<Songs open onGone={gone} />);
            const rain = screen.getByRole('button', { name: 'Rain' });
            point(rain, 'pointerdown', at(300, 200, 0));
            for (let step = 1; step <= 5; step++) point(window, 'pointermove', at(300 + step * 30, 200, step * 16));
            await act(async () => { point(window, 'pointerup', at(450, 200, 84)); });
            expect(throwAway).toHaveBeenCalledWith('a');
            expect(lying()).toEqual(['Night drive', 'Bring back Rain', 'Harbour']);
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bring back Rain' })); });
            expect(lying()).toEqual(['Night drive', 'Harbour', 'Rain']);
        });

        it('lie back in place when the hand stood still before it let go, and are not opened by it', async () => {
            render(<Songs open onGone={gone} />);
            const rain = screen.getByRole('button', { name: 'Rain' });
            point(rain, 'pointerdown', at(300, 200, 0));
            for (let step = 1; step <= 5; step++) point(window, 'pointermove', at(300 + step * 30, 200, step * 16));
            await act(async () => {
                point(window, 'pointerup', at(450, 200, 400));
                fireEvent.click(rain);
            });
            expect(throwAway).not.toHaveBeenCalled();
            expect(open).not.toHaveBeenCalled();
            expect(rain.style.transform).toBe('');
        });

        it('go by Delete too, the place has the keys then, and Ctrl+Z takes back the last one', async () => {
            render(<><Keymap /><Songs open onGone={gone} /></>);
            screen.getByRole('button', { name: 'Harbour' }).focus();
            await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'Delete' }); });
            expect(lying()).toEqual(['Night drive', 'Rain', 'Bring back Harbour']);
            expect(screen.getByRole('button', { name: 'Bring back Harbour' })).toHaveFocus();
            await act(async () => { fireEvent.keyDown(document.activeElement!, { key: 'z', ctrlKey: true }); });
            expect(lying()).toEqual(['Night drive', 'Rain', 'Harbour']);
            expect(document.activeElement).not.toBe(document.body);
        });

        it('leave the open song where it is', async () => {
            render(<><Keymap /><Songs open onGone={gone} /></>);
            expect(screen.queryByRole('button', { name: 'Throw Night drive away' })).toBeNull();
            await act(async () => { fireEvent.keyDown(screen.getByRole('button', { name: 'Night drive', current: true }), { key: 'Delete' }); });
            expect(throwAway).not.toHaveBeenCalled();
        });
    });
});
