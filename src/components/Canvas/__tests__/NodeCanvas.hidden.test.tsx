/**
 * The canvas hidden behind another surface and shown again (`CanvasActivity`
 * lets its effects go while hidden). A frame that was
 * waiting when it hid is cancelled; what it would have reset must not keep
 * the next one from being asked for, or the cursor the others see stops for
 * good once the canvas is back.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeCanvas } from '../NodeCanvas';
import { CanvasActivity } from '../CanvasActivity';
import { useCorePresence } from '../../../core/corePresenceStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';


vi.mock('../../Nodes/NodeWrapper', () => ({
    NodeWrapper: () => null,
}));

/** Frames asked for and not yet run or cancelled. */
let frames = new Map<number, FrameRequestCallback>();

beforeEach(() => {
    frames = new Map();
    let next = 1;
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
        frames.set(next, run);
        return next++;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    useGraphStore.setState({
        nodes: new Map(), connections: new Map(), connectionsByNode: new Map(),
        rootNodeIds: [], selectedNodeIds: new Set(), selectedConnectionIds: new Set(),
        clipboard: null, version: 0,
    });
    useCanvasStore.getState().resetView();
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    useCorePresence.setState({ active: false });
});

function runFrames() {
    const due = [...frames.values()];
    frames.clear();
    act(() => { for (const run of due) run(performance.now()); });
}

const canvas = (shown: boolean) => <CanvasActivity shown={shown}><NodeCanvas /></CanvasActivity>;

describe('the canvas shown again', () => {
    it('publishes the cursor again after its frame was cancelled when it hid', () => {
        const setCursor = vi.fn();
        useCorePresence.setState({ active: true, setCursor });
        const { container, rerender } = render(canvas(true));
        runFrames();
        const paper = () => container.querySelector('.node-canvas')!;
        fireEvent.mouseMove(paper(), { clientX: 10, clientY: 10 });
        expect(frames.size).toBe(1);
        act(() => rerender(canvas(false)));
        act(() => rerender(canvas(true)));
        runFrames();
        setCursor.mockClear();
        fireEvent.mouseMove(paper(), { clientX: 20, clientY: 20 });
        runFrames();
        expect(setCursor).toHaveBeenCalledTimes(1);
    });
});
