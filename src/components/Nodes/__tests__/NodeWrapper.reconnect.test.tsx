/** Dragging cards by their header, on a served patch: what the hand does is one edit, and one step of undo. */

import { act, fireEvent, render, screen } from '@testing-library/react';
import { Profiler, type MouseEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeWrapper } from '../NodeWrapper';
import { closePatch, openPatch, settled, shown, type OpenPatch } from '../../../core/__tests__/corePatch';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';

vi.mock('../SpeakerNode', () => ({
    SpeakerNode: ({ handleHeaderMouseDown }: { handleHeaderMouseDown?: (event: MouseEvent) => void }) => (
        <button type="button" data-testid="drag-handle" onMouseDown={handleHeaderMouseDown}>speaker</button>
    ),
}));

describe('dragging a card', () => {
    beforeEach(async () => {
        useCanvasStore.setState({ isConnecting: false, connectingFrom: null, pendingDisconnect: null, hoverTarget: null, zoom: 1 });
        open = await openPatch(['node one audio.out', 'node two audio.out', 'node fx audio.filter', 'layout node one place x=0 y=0', 'layout node two place x=200 y=0', 'layout node fx place x=400 y=0']);
    });
    afterEach(closePatch);
    let open: OpenPatch;
    const until = async (done: () => boolean) => { for (let n = 0; n < 200 && !done(); n++) await new Promise((resolve) => setTimeout(resolve, 0)); };
    const history = () => useHistoryStore.getState();
    const choose = (...ids: string[]) => act(() => useGraphStore.setState({ selectedNodeIds: new Set(ids) }));

    it('marks every card root for geometry observation', () => {
        const { container } = render(<><NodeWrapper node={shown('one')} /><NodeWrapper node={shown('fx')} /></>);
        expect(container.querySelector('[data-canvas-node-root="one"]')).not.toBeNull();
        expect(container.querySelector('[data-canvas-node-root="fx"]')).not.toBeNull();
    });

    it('is drawn again for what is its own, not for another card or a zoom', () => {
        const drawn = vi.fn();
        render(<Profiler id="fx" onRender={drawn}><NodeWrapper node={shown('fx')} /></Profiler>);
        const wire = (id: string, from: string) => act(() => useGraphStore.setState((state) => {
            const connections = new Map(state.connections).set(id, { id, sourceNodeId: from, sourcePortId: 'audio', targetNodeId: 'two', targetPortId: 'audio', type: 'audio' });
            return { connections, connectionsByNode: state._rebuildConnectionIndex(connections) };
        }));
        drawn.mockClear();
        wire('two.audio', 'one');
        choose('one');
        act(() => useCanvasStore.setState({ zoom: 0.5 }));
        expect(drawn).not.toHaveBeenCalled();
        wire('two.audio', 'fx');
        expect(drawn).toHaveBeenCalled();
    });

    it('keeps clicks out of the history, toggles with Shift, and closes one drag of a group on blur', async () => {
        choose('one', 'two');
        const view = render(<NodeWrapper node={shown('one')} />);
        const handle = screen.getByTestId('drag-handle');

        fireEvent.mouseDown(handle, { button: 0, clientX: 10, clientY: 10 });
        fireEvent.mouseMove(window, { clientX: 12, clientY: 12 });
        fireEvent.mouseUp(window);
        await settled();
        expect(history().entries).toHaveLength(0);
        expect(useGraphStore.getState().selectedNodeIds).toEqual(new Set(['one']));

        choose('one', 'two');
        fireEvent.mouseDown(handle, { button: 0, clientX: 10, clientY: 10, shiftKey: true });
        expect(useGraphStore.getState().selectedNodeIds).toEqual(new Set(['two']));

        choose('one', 'two');
        fireEvent.mouseDown(handle, { button: 0, clientX: 10, clientY: 10 });
        fireEvent.mouseMove(window, { clientX: 30, clientY: 20 });
        await settled();
        fireEvent.mouseMove(window, { clientX: 40, clientY: 30 });
        await settled();
        // Still in the hand: nothing to undo yet, though the engine has taken two moves.
        expect(history().entries).toHaveLength(0);
        fireEvent.blur(window);
        await settled();
        expect(history().entries).toHaveLength(1);
        expect(shown('one').position).toEqual({ x: 30, y: 20 });
        expect(shown('two').position).toEqual({ x: 230, y: 20 });
        act(() => history().undo());
        await settled();
        expect([shown('one').position, shown('two').position]).toEqual([{ x: 0, y: 0 }, { x: 200, y: 0 }]);
        view.unmount();
        expect(history().entries).toHaveLength(1);
    });

    it('closes the drag in hand when the card goes away', async () => {
        const view = render(<NodeWrapper node={shown('one')} />);
        fireEvent.mouseDown(screen.getByTestId('drag-handle'), { button: 0, clientX: 0, clientY: 0 });
        fireEvent.mouseMove(window, { clientX: 10, clientY: 0 });
        await settled();
        expect(history().entries).toHaveLength(0);
        view.unmount();
        await settled();
        expect(history().entries).toHaveLength(1);
        expect(shown('one').position).toEqual({ x: 10, y: 0 });
    });

    /*
     * The engine is started again under the hand (`coreRestart.integration.test.ts`
     * does it with a real one): it reads its patch from the file, the same
     * session meets it through its new door, and the hand has not let go.
     */
    it('goes on through a restart of the engine, and what it took is one step of undo', async () => {
        const { engine, session } = open;
        render(<NodeWrapper node={shown('one')} />);
        fireEvent.mouseDown(screen.getByTestId('drag-handle'), { button: 0, clientX: 0, clientY: 0 });
        fireEvent.mouseMove(window, { clientX: 20, clientY: 0 });
        await settled();

        for (const client of [...engine.clients]) engine.leave(client);
        await act(async () => void (await until(() => session.status !== 'live')));
        // Moved while nobody answers.
        fireEvent.mouseMove(window, { clientX: 60, clientY: 0 });
        await act(async () => void (await session.retarget({ word: 'new' })));
        expect(session.status).toBe('live');
        await settled();

        fireEvent.mouseMove(window, { clientX: 80, clientY: 0 });
        await settled();
        expect(history().entries).toHaveLength(0);
        fireEvent.mouseUp(window);
        await settled();
        expect(shown('one').position).toEqual({ x: 80, y: 0 });
        expect(engine.layout.nodes.get('one')!.sets.get('x')).toBe('80');
        expect(history().entries).toHaveLength(1);
        expect(history().open).toBeNull();

        act(() => history().undo());
        await settled();
        expect(shown('one').position).toEqual({ x: 0, y: 0 });
        // And the next drag is a step of its own.
        fireEvent.mouseDown(screen.getByTestId('drag-handle'), { button: 0, clientX: 0, clientY: 0 });
        fireEvent.mouseMove(window, { clientX: 7, clientY: 0 });
        fireEvent.mouseUp(window);
        await settled();
        expect(history().entries).toHaveLength(1);
        expect(shown('one').position).toEqual({ x: 7, y: 0 });
    });

    it('let go while the engine is away, it leaves no step open', async () => {
        const { engine, session } = open;
        const { rerender } = render(<NodeWrapper node={shown('one')} />);
        fireEvent.mouseDown(screen.getByTestId('drag-handle'), { button: 0, clientX: 0, clientY: 0 });
        fireEvent.mouseMove(window, { clientX: 20, clientY: 0 });
        await settled();
        for (const client of [...engine.clients]) engine.leave(client);
        await act(async () => void (await until(() => session.status !== 'live')));
        fireEvent.mouseMove(window, { clientX: 60, clientY: 0 });
        fireEvent.mouseUp(window);
        await act(async () => void (await session.retarget({ word: 'new' })));
        await settled();

        // The card is where the engine has it, nothing is held, and the next drag is a step of its own.
        expect(shown('one').position).toEqual({ x: 20, y: 0 });
        expect(history().open).toBeNull();
        const before = history().entries.length;
        rerender(<NodeWrapper node={shown('one')} />);
        fireEvent.mouseDown(screen.getByTestId('drag-handle'), { button: 0, clientX: 0, clientY: 0 });
        fireEvent.mouseMove(window, { clientX: 7, clientY: 0 });
        fireEvent.mouseUp(window);
        await settled();
        expect(shown('one').position).toEqual({ x: 27, y: 0 });
        expect(history().entries).toHaveLength(before + 1);
        act(() => history().undo());
        await settled();
        expect(shown('one').position).toEqual({ x: 20, y: 0 });
    });
});

describe('going inside a card', () => {
    beforeEach(async () => {
        useCanvasStore.setState({ openNodeId: null, roomNodeId: null });
        await openPatch(['node fx audio.filter', 'layout node fx place x=0 y=0']);
    });
    afterEach(closePatch);
    const now = () => { const { openNodeId, roomNodeId } = useCanvasStore.getState(); return [openNodeId, roomNodeId]; };
    /** What a browser says of a second press in the same place: `detail` counts them. */
    const press = (detail: number, on = '.oj-node__header') => {
        const head = document.querySelector(on)!;
        fireEvent.mouseDown(head, { button: 0, detail });
        fireEvent.mouseUp(window);
        fireEvent.click(head, { detail });
    };

    it('takes a double click, and another one to come out: the card is left as it was', () => {
        const { container } = render(<NodeWrapper node={shown('fx')} />);
        press(1);
        expect(now()).toEqual(['fx', null]);
        press(2);
        expect(now()).toEqual(['fx', 'fx']);
        expect(container.querySelector('.oj-node.is-room')).not.toBeNull();
        press(1);
        expect(now()).toEqual(['fx', 'fx']);
        press(2);
        expect(now()).toEqual([null, null]);
        expect(container.querySelector('.oj-node.is-room')).toBeNull();
    });

    it('stays where it is while a double click renames it', () => {
        render(<NodeWrapper node={shown('fx')} />);
        press(1, '.name-field');
        press(2, '.name-field');
        expect(now()).toEqual([null, null]);
        press(1);
        press(2);
        press(1, '.name-field');
        press(2, '.name-field');
        expect(now()).toEqual(['fx', 'fx']);
    });

    it('is folded up with the choice let go', () => {
        render(<NodeWrapper node={shown('fx')} />);
        press(1);
        press(2);
        act(() => useGraphStore.setState({ selectedNodeIds: new Set() }));
        expect(now()).toEqual([null, null]);
    });
});
