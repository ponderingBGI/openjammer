/**
 * The canvas hidden behind another surface and shown again (on the core,
 * `CanvasActivity` lets its effects go while hidden). A frame that was
 * waiting when it hid is cancelled; what it would have reset must not keep
 * the next one from being asked for, or the cables' levels and the cursor
 * the others see stop for good once the canvas is back.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeCanvas } from '../NodeCanvas';
import { CanvasActivity } from '../CanvasActivity';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';
import { useCorePresence } from '../../../core/corePresenceStore';
import { resolveKeydown } from '../../../keymap/arbiter';
import { useAudioStore } from '../../../store/audioStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';

const levels = new Set<(levels: Map<string, number>) => void>();
vi.mock('../../../audio/executor', () => ({
    getExecutor: () => ({
        subscribeSignalLevels: (deliver: (levels: Map<string, number>) => void) => {
            levels.add(deliver);
            return () => levels.delete(deliver);
        },
    }),
}));

vi.mock('../../Nodes/NodeWrapper', () => ({
    NodeWrapper: () => null,
}));

/** Frames asked for and not yet run or cancelled. */
let frames = new Map<number, FrameRequestCallback>();
let asked = 0;

beforeEach(() => {
    frames = new Map();
    asked = 0;
    let next = 1;
    vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => {
        asked += 1;
        frames.set(next, run);
        return next++;
    });
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id); });
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    _resetCoreModeForTests(true);
    useGraphStore.setState({
        nodes: new Map(), connections: new Map(), connectionsByNode: new Map(),
        rootNodeIds: [], selectedNodeIds: new Set(), selectedConnectionIds: new Set(),
        clipboard: null, version: 0,
    });
    useCanvasStore.getState().resetView();
});

afterEach(() => {
    cleanup();
    levels.clear();
    vi.unstubAllGlobals();
    _resetCoreModeForTests();
    useCorePresence.setState({ active: false });
});

function runFrames() {
    const due = [...frames.values()];
    frames.clear();
    act(() => { for (const run of due) run(performance.now()); });
}

const canvas = (shown: boolean) => <CanvasActivity shown={shown}><NodeCanvas /></CanvasActivity>;

describe('the canvas shown again', () => {
    it('asks for frames of cable levels again after one was cancelled when it hid', () => {
        const { rerender } = render(canvas(true));
        runFrames();
        act(() => { for (const deliver of levels) deliver(new Map([['a', 0.5]])); });
        expect(frames.size).toBe(1);
        act(() => rerender(canvas(false)));
        expect(frames.size).toBe(0);
        act(() => rerender(canvas(true)));
        runFrames();
        const before = asked;
        act(() => { for (const deliver of levels) deliver(new Map([['a', 0.7]])); });
        expect(asked).toBe(before + 1);
    });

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

    it('on the old engine, a typed note held while the surface changes sounds until its key is let go', () => {
        // The old engine's notes are played from the canvas's own key handlers.
        _resetCoreModeForTests(false);
        const emit = vi.fn();
        const release = vi.fn();
        useAudioStore.setState({ currentMode: 2, activeKeyboardId: 'keyboard-1', emitKeyboardSignal: emit, releaseKeyboardSignal: release });
        const { rerender } = render(canvas(true));
        act(() => { resolveKeydown(new KeyboardEvent('keydown', { key: 'q', bubbles: true })); });
        expect(emit).toHaveBeenCalledTimes(1);
        act(() => rerender(canvas(false)));
        expect(release).not.toHaveBeenCalled();
        act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { key: 'q', bubbles: true })); });
        expect(release).toHaveBeenCalledTimes(1);
    });
});
