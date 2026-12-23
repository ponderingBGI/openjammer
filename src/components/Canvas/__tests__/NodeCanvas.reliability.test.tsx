import { act, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeCanvas } from '../NodeCanvas';
import { resolveKeydown } from '../../../keymap/arbiter';
import { closePatch, openPatch, settled, showPatch } from '../../../core/__tests__/corePatch';
import { useAudioStore } from '../../../store/audioStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';


const observedNodeRoots: Element[] = [];
let resizeCallback: ResizeObserverCallback | undefined;
let nodeRenderCount = 0;
vi.mock('../../Nodes/NodeWrapper', () => ({
    NodeWrapper: ({ node }: { node: { id: string; type: string } }) => {
        nodeRenderCount += 1;
        return <div data-canvas-node-root={node.id}><div className={`${node.type}-node`} /></div>;
    },
}));

class ResizeObserverStub {
    constructor(callback: ResizeObserverCallback) { resizeCallback = callback; }
    observe(element: Element) { observedNodeRoots.push(element); }
    disconnect() {}
}

describe('NodeCanvas reliability', () => {
    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', ResizeObserverStub);
        useCanvasStore.getState().resetView();
        observedNodeRoots.length = 0;
        resizeCallback = undefined;
        nodeRenderCount = 0;
    });

    it('observes the card that is seen, not its marker, and lays out again when it changes size', () => {
        showPatch(['node fx audio.filter']);
        render(<NodeCanvas />);
        expect(observedNodeRoots.some(element => element.classList.contains('effect-node'))).toBe(true);
        const rendersBeforeResize = nodeRenderCount;
        act(() => resizeCallback?.([], {} as ResizeObserver));
        expect(nodeRenderCount).toBeGreaterThan(rendersBeforeResize);
    });

    afterEach(() => {
        closePatch();
        vi.unstubAllGlobals();
    });

    it('republishes the canvas rect when its surface ancestor finishes entering', () => {
        let rect = { left: -10, top: -7, width: 800, height: 600 };
        const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
            ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height,
            x: rect.left, y: rect.top, toJSON: () => ({}),
        }));
        const { container } = render(<div data-surface-root><NodeCanvas /></div>);
        expect(useCanvasStore.getState().canvasRect.left).toBe(-10);

        rect = { left: 32, top: 18, width: 800, height: 600 };
        act(() => { container.querySelector('[data-surface-root]')?.dispatchEvent(new Event('animationend')); });

        expect(useCanvasStore.getState().canvasRect).toEqual(rect);
        spy.mockRestore();
    });

    it('keeps the canvas point under a ctrl-wheel anchor pixel-locked with a non-zero rect', () => {
        const rect = { left: 40, top: 25, width: 800, height: 600 };
        const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({
            ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height,
            x: rect.left, y: rect.top, toJSON: () => ({}),
        }));
        const { container } = render(<NodeCanvas />);
        const anchor = { x: 310, y: 240 };
        useCanvasStore.setState({ canvasRect: { left: -10, top: -7, width: 821, height: 612 } });
        const before = useCanvasStore.getState().screenToCanvas(anchor);

        act(() => {
            container.querySelector('.node-canvas')?.dispatchEvent(new WheelEvent('wheel', {
                clientX: anchor.x, clientY: anchor.y, deltaY: -100, ctrlKey: true,
                bubbles: true, cancelable: true,
            }));
        });

        const after = useCanvasStore.getState().screenToCanvas(anchor);
        expect(useCanvasStore.getState().canvasRect).toEqual(rect);
        expect(after.x).not.toBeCloseTo(before.x, 3);
        expect(after.x).toBeCloseTo((anchor.x - rect.left - useCanvasStore.getState().pan.x) / useCanvasStore.getState().zoom, 6);
        expect(after.y).toBeCloseTo((anchor.y - rect.top - useCanvasStore.getState().pan.y) / useCanvasStore.getState().zoom, 6);
        spy.mockRestore();
    });
    /*
     * A rig lands, `focusRig()` switches the app into that rig's keyboard mode so
     * typing plays — and until this was fixed, `Ctrl+Z` was dead from that moment
     * on. Chords are not notes: anything carrying Ctrl/Cmd must reach the canvas
     * in every mode, or the first thing a first-run player ever does is the one
     * thing they cannot take back.
     */
    it.each([
        ['undo', { key: 'z', ctrlKey: true }, 0, 0],
        ['redo', { key: 'z', ctrlKey: true, shiftKey: true }, 1, 1],
    ] as const)('runs %s from a keyboard mode, not only config mode', async (which, chord, expectedCursor, expectedNodes) => {
        const { binding } = await openPatch();
        useAudioStore.setState({ currentMode: 3 });
        render(<NodeCanvas />);

        await act(async () => void (await binding.addKind('audio.out', { x: 10, y: 20 })));
        expect(useHistoryStore.getState().cursor).toBe(1);
        if (which === 'redo') {
            act(() => { resolveKeydown(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })); });
            await settled();
            expect(useHistoryStore.getState().cursor).toBe(0);
        }

        act(() => { resolveKeydown(new KeyboardEvent('keydown', { ...chord, bubbles: true })); });
        await settled();

        expect(useAudioStore.getState().currentMode).toBe(3);
        expect(useHistoryStore.getState().cursor).toBe(expectedCursor);
        expect(useGraphStore.getState().rootNodeIds).toHaveLength(expectedNodes);
    });
});
