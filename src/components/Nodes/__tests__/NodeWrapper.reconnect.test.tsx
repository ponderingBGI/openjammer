/** Dragging cards by their header, on a served patch: what the hand does is one edit, and one step of undo. */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeWrapper } from '../NodeWrapper';
import { closePatch, openPatch, settled, shown } from '../../../core/__tests__/corePatch';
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
        await openPatch(['node one audio.out', 'node two audio.out', 'node fx audio.filter', 'layout node one place x=0 y=0', 'layout node two place x=200 y=0', 'layout node fx place x=400 y=0']);
    });
    afterEach(closePatch);
    const history = () => useHistoryStore.getState();
    const choose = (...ids: string[]) => act(() => useGraphStore.setState({ selectedNodeIds: new Set(ids) }));

    it('marks every card root for geometry observation', () => {
        const { container } = render(<><NodeWrapper node={shown('one')} /><NodeWrapper node={shown('fx')} /></>);
        expect(container.querySelector('[data-canvas-node-root="one"]')).not.toBeNull();
        expect(container.querySelector('[data-canvas-node-root="fx"]')).not.toBeNull();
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
});
