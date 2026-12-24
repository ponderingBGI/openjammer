/** All the songs, one step back: which sheets there are, and what a press on one does. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Songs from '../Songs';
import { attachStage } from '../deskFlight';
import { useWebProject, type WebProjectActions } from '../../../core/web/webProjectStore';
import { useSetList } from '../../../core/setList';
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
        id: 'n',
        name: 'Night drive',
        recent: [{ id: 'a', name: 'Rain' }, { id: 'b', name: 'Harbour' }] as never,
        examples: ['start', 'beat'] as never,
        actions: { open, rename, create: vi.fn(async () => {}), createFrom: vi.fn(async () => {}), look: async () => null, lookAtExample: async () => null } as unknown as WebProjectActions,
    });
    useUiViewStore.getState().setSurface('songs');
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    useWebProject.setState({ id: null, name: '', recent: [], examples: [], actions: null });
    useSetList.setState({ songs: [], pressed: null, waits: null });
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

    describe('of the set', () => {
        const [night, rain, harbour] = [{ id: 'n', name: 'Night drive' }, { id: 'a', name: 'Rain' }, { id: 'b', name: 'Harbour' }] as const;
        const order = () => useSetList.getState().songs.map(({ name }) => name);
        const lying = () => sheets().slice(0, 3);
        const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

        it('lie first in their order, joined by cables', () => {
            useSetList.setState({ songs: [harbour, night] });
            render(<Songs open onGone={gone} />);
            expect(lying()).toEqual(['Harbour', 'Night drive', 'Rain']);
            expect([...document.querySelectorAll<SVGPathElement>('.set-cable')].map(({ dataset }) => [dataset.from, dataset.to])).toEqual([['b', 'now']]);
        });

        it('fill up where they were pressed until their line, also when they are not the next, and only while they wait', () => {
            useSetList.setState({ songs: [harbour, rain, night] });
            render(<Songs open onGone={gone} />);
            const filling = () => [...document.querySelectorAll('.song-comes')].map((edge) => edge.closest('button')!.getAttribute('aria-label'));
            // Whole milliseconds: a clock with fractions gives 8999.999999999996 on some computers.
            const from = Math.floor(performance.now()) - 1000;
            act(() => useSetList.setState({ pressed: harbour, waits: { from, until: from + 9000 } }));
            expect(filling()).toEqual(['Harbour']);
            const edge = document.querySelector<SVGElement>('.song-comes .set-fills')!;
            expect(edge.style.getPropertyValue('--set-wait')).toBe('9000ms');
            // A second of it is over already.
            expect(parseFloat(edge.style.animationDelay)).toBeLessThanOrEqual(-1000);
            act(() => useSetList.setState({ pressed: null, waits: null }));
            expect(filling()).toEqual([]);
        });

        it('come in and go out by a press, the open one with the first', () => {
            render(<Songs open onGone={gone} />);
            expect(screen.queryByRole('button', { name: 'Put Night drive in the set' })).toBeNull();
            press('Put Harbour in the set');
            expect(lying()).toEqual(['Night drive', 'Harbour', 'Rain']);
            press('Put Rain in the set');
            press('Take Night drive out of the set');
            expect(order()).toEqual(['Harbour', 'Rain']);
            press('Take Rain out of the set');
            expect(order()).toEqual([]);
            expect(document.querySelector('.set-cable')).toBeNull();
        });

        it('change places with Alt and an arrow, and come in by it', () => {
            render(<Songs open onGone={gone} />);
            const alt = (name: string, key: string) => fireEvent.keyDown(document.querySelector(`.song-sheet[aria-label="${name}"]`)!, { key, altKey: true });
            alt('Night drive', 'ArrowRight');
            expect(order()).toEqual([]);
            alt('Rain', 'ArrowRight');
            alt('Harbour', 'ArrowLeft');
            expect(order()).toEqual(['Night drive', 'Rain', 'Harbour']);
            alt('Harbour', 'ArrowLeft');
            expect(lying()).toEqual(['Night drive', 'Harbour', 'Rain']);
        });

        it('are carried to their place, which is free before the hand lets go, and shaken out', () => {
            // Three places in a row, each 200 wide and 100 high.
            const spot = (item: HTMLElement) => [...item.parentElement!.children].filter((one) => !one.matches('.songs__set')).indexOf(item);
            const said = { offsetLeft: (item: HTMLElement) => (item.matches('.songs__all > li') ? spot(item) * 220 : 0), offsetWidth: () => 200, offsetHeight: () => 100, offsetTop: () => 0 };
            for (const [name, get] of Object.entries(said)) vi.spyOn(HTMLElement.prototype, name as 'offsetLeft', 'get').mockImplementation(function (this: HTMLElement) { return get(this); });
            vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
            let now = 1000;
            vi.spyOn(performance, 'now').mockImplementation(() => now);
            const point = (on: Element | Window, type: string, x: number, after = 300) => {
                now += after;
                const event = new PointerEvent(type, { bubbles: true, pointerId: 1, button: 0, clientX: x, clientY: 50 });
                Object.defineProperty(event, 'timeStamp', { value: now });
                act(() => { on.dispatchEvent(event); });
            };
            useSetList.setState({ songs: [night, rain] });
            render(<Songs open onGone={gone} />);
            const taken = screen.getByRole('button', { name: 'Harbour' });
            point(taken, 'pointerdown', 540);
            // Over the left half of the open one: before it.
            point(window, 'pointermove', 400);
            point(window, 'pointermove', 60);
            point(window, 'pointermove', 59);
            expect(lying()).toEqual(['Harbour', 'Night drive', 'Rain']);
            expect(order()).toEqual(['Night drive', 'Rain']);
            // Over its own free place it stays so.
            point(window, 'pointermove', 40);
            expect(lying()).toEqual(['Harbour', 'Night drive', 'Rain']);
            point(window, 'pointerup', 40);
            expect(order()).toEqual(['Harbour', 'Night drive', 'Rain']);

            point(taken, 'pointerdown', 100);
            for (const x of [160, 90, 160, 90, 160]) for (const part of [0.5, 1]) point(window, 'pointermove', 100 + (x - 100) * part, 40);
            expect(order()).toEqual(['Night drive', 'Rain']);
            expect(lying()).toEqual(['Night drive', 'Rain', 'Harbour']);
            // At once over another place, where the hand rests and says nothing more.
            point(window, 'pointermove', 310, 100);
            expect(lying()).toEqual(['Night drive', 'Rain', 'Harbour']);
            for (let i = 0; i < 5; i++) act(() => { now += 100; vi.advanceTimersByTime(100); });
            expect(lying()).toEqual(['Night drive', 'Harbour', 'Rain']);
            point(window, 'pointerup', 310);
            expect(order()).toEqual(['Night drive', 'Harbour', 'Rain']);
        });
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

        it('leave the set too, and come back to their place in it', async () => {
            const songs = [{ id: 'a', name: 'Rain' }, { id: 'n', name: 'Night drive' }];
            useSetList.setState({ songs });
            render(<Songs open onGone={gone} />);
            screen.getByRole('button', { name: 'Throw Rain away' }).focus();
            await act(async () => { fireEvent.click(document.activeElement!); });
            expect(useSetList.getState().songs).toEqual([]);
            await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bring back Rain' })); });
            expect(useSetList.getState().songs).toEqual(songs);
            expect(lying().slice(0, 2)).toEqual(['Rain', 'Night drive']);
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
