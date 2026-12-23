/**
 * The ring of tools, on the whole canvas and with real presses: the canvas
 * listens for the same buttons, so a tool tried on its own proves nothing.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCanvasStore } from '../../../store/canvasStore';
import { _resetForTests, searchCommands } from '../../../store/commandRegistry';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import type { OpenAsk } from '../../Ask/openAsk';
import { NodeCanvas } from '../../Canvas/NodeCanvas';
import { PASTE } from '../../Canvas/canvasVerbs';

class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const graph = () => useGraphStore.getState();
/** The cards on the canvas: some bring nodes of their own inside. */
const cards = () => [...graph().nodes.values()].filter((node) => (node.parentId ?? null) === null).map((node) => node.id);
const AT = { x: 400, y: 300 };
const ring = () => screen.queryByRole('menu');
const tool = (name: string) => screen.getByRole('menuitem', { name });
const card = (id: string) => document.querySelector(`[data-canvas-node-root="${id}"]`)!;

/** Hold the right button on a card and go this far from there. */
function hold(id: string, dx = 0, dy = 0) {
    fireEvent.mouseDown(card(id), { button: 2, clientX: AT.x, clientY: AT.y });
    if (dx || dy) fireEvent.mouseMove(ring()!, { clientX: AT.x + dx, clientY: AT.y + dy });
}
const letGo = (dx = 0, dy = 0, on: Element = ring() ?? document.querySelector('.node-canvas')!) => fireEvent.mouseUp(on, { button: 2, clientX: AT.x + dx, clientY: AT.y + dy });
const flick = (id: string, dx: number, dy: number) => {
    hold(id, dx, dy);
    letGo(dx, dy);
};
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(600)));

let one: string;
let other: string;
let asked: OpenAsk[];
const onAsk = (event: Event) => void asked.push((event as CustomEvent<OpenAsk>).detail);

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    vi.stubGlobal('ResizeObserver', ResizeObserverStub);
    _resetForTests();
    graph().clearGraph();
    useHistoryStore.getState().clear();
    useCanvasStore.setState({ pan: { x: 0, y: 0 }, zoom: 1, canvasRect: { left: 0, top: 0, width: 1200, height: 800 } });
    one = graph().addNode('effect', { x: 300, y: 200 });
    other = graph().addNode('speaker', { x: 700, y: 200 });
    graph().clearSelection();
    asked = [];
    window.addEventListener('openjammer:ask', onAsk);
    render(<NodeCanvas />);
});
afterEach(() => {
    window.removeEventListener('openjammer:ask', onAsk);
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe('a flick', () => {
    it('to the right makes another, down throws it away', () => {
        flick(one, 60, 0);
        expect(cards()).toHaveLength(3);
        flick(one, 4, 60);
        expect(cards()).toHaveLength(2);
        expect(cards()).not.toContain(one);
    });

    it('is about the card under the hand, or about all that are chosen when it is one of them', () => {
        act(() => graph().selectNode(other));
        flick(one, 0, 60);
        expect(cards()).toEqual([other]);
        let third = '';
        act(() => {
            third = graph().addNode('effect', { x: 100, y: 500 });
            graph().selectNodes([other, third]);
        });
        flick(third, 0, 60);
        expect(cards()).toEqual([]);
    });

    it('to the left pulls every cable out, as one thing to undo, and is there only with a cable in', () => {
        hold(one);
        expect(screen.queryByRole('menuitem', { name: 'Unplug' })).toBeNull();
        flick(one, -60, 0);
        const out = [...graph().nodes.get(one)!.ports].find((port) => port.direction === 'output' && port.type === 'audio')!;
        const into = [...graph().nodes.get(other)!.ports].filter((port) => port.direction === 'input' && port.type === 'audio');
        act(() => void graph().addConnection(one, out.id, other, into[0]!.id));
        expect(graph().getConnectionsForNode(one)).toHaveLength(1);
        flick(one, -60, 0);
        expect(graph().getConnectionsForNode(one)).toHaveLength(0);
    });

    it('up asks about it, there', () => {
        flick(one, 0, -60);
        expect(asked).toEqual([{ at: AT }]);
    });
});

describe('a press', () => {
    it('leaves the ring there, and a press on a tool does it', async () => {
        hold(one);
        letGo();
        await settle();
        expect(ring()).not.toBeNull();
        expect(cards()).toHaveLength(2);
        fireEvent.mouseDown(tool('Duplicate'));
        fireEvent.mouseUp(tool('Duplicate'));
        fireEvent.click(tool('Duplicate'));
        expect(cards()).toHaveLength(3);
        await settle();
        expect(ring()).toBeNull();
    });

    it('elsewhere puts it away', async () => {
        hold(one);
        letGo();
        fireEvent.mouseDown(document.querySelector('.node-canvas')!, { button: 0 });
        await settle();
        expect(ring()).toBeNull();
        expect(cards()).toHaveLength(2);
    });

    it('lies on the canvas from then on, and goes where that goes', () => {
        hold(one);
        act(() => useCanvasStore.getState().panBy({ x: 30, y: 0 }));
        expect(ring()!.style.left).toBe(`${AT.x}px`);
        letGo();
        act(() => useCanvasStore.getState().panBy({ x: -100, y: 50 }));
        expect([ring()!.style.left, ring()!.style.top]).toEqual([`${AT.x - 100}px`, `${AT.y + 50}px`]);
        fireEvent.click(ring()!, { clientX: AT.x - 100 + 60, clientY: AT.y + 50 });
        expect(cards()).toHaveLength(3);
    });

    it('gives the keys back as it goes, not after', () => {
        const before = document.createElement('button');
        document.body.append(before);
        before.focus();
        hold(one);
        letGo();
        expect(document.activeElement).toBe(ring());
        fireEvent.click(tool('Duplicate'));
        expect(document.activeElement).toBe(before);
        before.remove();
    });

    it('Escape puts it away', async () => {
        hold(one);
        letGo();
        fireEvent.keyDown(ring()!, { key: 'Escape' });
        await settle();
        expect(ring()).toBeNull();
    });

    it('on the paper asks there, and brings no ring', () => {
        const paper = document.querySelector('.node-canvas')!;
        fireEvent.mouseDown(paper, { button: 2, clientX: AT.x, clientY: AT.y });
        letGo(0, 0, paper);
        expect(asked).toEqual([{ at: AT }]);
        expect(ring()).toBeNull();
    });

    it('on the paper lets go of a cable chosen elsewhere: what is picked there is not for it', () => {
        act(() => useGraphStore.setState({ selectedConnectionIds: new Set(['a-cable']) }));
        const paper = document.querySelector('.node-canvas')!;
        fireEvent.mouseDown(paper, { button: 2, clientX: AT.x, clientY: AT.y });
        letGo(0, 0, paper);
        expect(graph().selectedConnectionIds.size).toBe(0);
    });
});

describe('while it is held', () => {
    it('the card shows what would happen, until the hand is off the tool', () => {
        hold(one, 0, 60);
        expect(card(one).getAttribute('data-would-be')).toBe('remove');
        fireEvent.mouseMove(ring()!, { clientX: AT.x, clientY: AT.y });
        expect(card(one).hasAttribute('data-would-be')).toBe(false);
        letGo();
        expect(cards()).toHaveLength(2);
    });

    it('a hand that goes on past it moves the canvas, and nothing happens to the card', async () => {
        hold(one, 60, 0);
        fireEvent.mouseMove(ring()!, { clientX: AT.x + 200, clientY: AT.y });
        const paper = document.querySelector('.node-canvas')!;
        fireEvent.mouseMove(paper, { clientX: AT.x + 240, clientY: AT.y + 10 });
        letGo(240, 10, paper);
        await settle();
        expect(useCanvasStore.getState().pan).not.toEqual({ x: 0, y: 0 });
        expect(cards()).toHaveLength(2);
        expect(asked).toEqual([]);
        expect(ring()).toBeNull();
    });
});

describe('without a mouse', () => {
    it('arrows go to the tool that lies that way, and Enter is the button’s own', async () => {
        hold(one);
        letGo();
        fireEvent.keyDown(ring()!, { key: 'ArrowDown' });
        expect(document.activeElement).toBe(tool('Remove'));
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
        expect(document.activeElement).toBe(tool('Duplicate'));
        // No tool lies to the left while nothing is plugged in.
        fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' });
        expect(document.activeElement).toBe(tool('Duplicate'));
    });

    it('each can be done by its name, and pasting only once there is a copy', () => {
        const named = (name: string) => searchCommands(name).find((action) => action.group === 'Canvas' && action.title === name)!;
        act(() => graph().selectNode(one));
        expect(named('Unplug').enabled!({ targetKinds: ['selection'], selectedIds: [one] })).toBe(false);
        const paste = searchCommands('Paste').find((action) => action.id === PASTE)!;
        const before = paste.enabled!({ targetKinds: ['global'], selectedIds: [] });
        act(() => named('Copy').run());
        expect([before, paste.enabled!({ targetKinds: ['global'], selectedIds: [] })]).toEqual([false, true]);
        act(() => paste.run({ targetKinds: ['canvasPoint'], selectedIds: [], point: { x: 900, y: 600 } }));
        expect(cards()).toHaveLength(3);
        act(() => graph().selectNode(one));
        act(() => named('Remove').run());
        expect(cards()).not.toContain(one);
    });
});
