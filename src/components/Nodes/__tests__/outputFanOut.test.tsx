/**
 * U5 — an output fans out; an input carries its cable with it.
 *
 * The bug this pins (UX-INV Q5, FH-1 finding F7): `handlePortMouseDown` armed a
 * pending disconnect on ANY port that already carried a cable, and the lookup
 * was symmetric. So mousedown on an output that was already wired MOVED its
 * cable — measured on the shipping build as `6 connections before, 6 after`,
 * with the Speaker silently unfed — and no gesture in the whole application
 * could send one output to two places.
 *
 * The asymmetry is the topology, not a special case: a cable is uniquely
 * identified by its INPUT end (an audio input holds one, enforced in
 * `graphStore.addConnection`), while an output end has no cardinality at all.
 *
 * The compensating half is here too, and it is the one the gate review caught
 * missing (1C-02): with the output grab now fanning out, the documented way to
 * MOVE a cable is to grab it at its input end and drop it on another input. That
 * gesture did nothing at all — `addConnection(input, input)` is refused by
 * `canConnect` — so the most natural DAW gesture in the app failed silently.
 *
 * These tests drive the real `NodeWrapper` port handlers on a served patch
 * (`corePatch.ts`): the engine answers after the hand has let go, so what is
 * said in the hand must not wait for it.
 */

import { act, fireEvent, render, screen } from '@testing-library/react';
import type { MouseEvent } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeWrapper } from '../NodeWrapper';
import { closePatch, openPatch, settled, shown } from '../../../core/__tests__/corePatch';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { subscribeAnnounce } from '../../../a11y/announce';

/** A stand-in faceplate that exposes the two port handlers as real buttons. */
function portHarness(testId: string) {
    return ({
        node,
        handlePortMouseDown,
        handlePortMouseUp,
    }: {
        node: { ports: { id: string; direction: string }[] };
        handlePortMouseDown?: (id: string, event: MouseEvent) => void;
        handlePortMouseUp?: (id: string, event: MouseEvent) => void;
    }) => (
        <div data-testid={testId}>
            {node.ports.map((port) => (
                <button
                    key={port.id}
                    type="button"
                    data-testid={`${testId}:${port.id}`}
                    onMouseDown={(event) => handlePortMouseDown?.(port.id, event)}
                    onMouseUp={(event) => handlePortMouseUp?.(port.id, event)}
                >
                    {port.id}
                </button>
            ))}
        </div>
    );
}

vi.mock('../SpeakerNode', () => ({ SpeakerNode: portHarness('speaker') }));
vi.mock('../MathNode', () => ({ MathNode: portHarness('mix') }));

/** A filter, a speaker and a mixer, with these wires; the filter's sound output is `audio:out` on the canvas. */
const rig = (...wires: string[]) => openPatch(['node fx audio.filter', 'node out audio.out', 'node mix audio.mix', ...wires]);
const cables = () => [...useGraphStore.getState().connections.values()].map((wire) => `${wire.sourceNodeId}.${wire.sourcePortId} > ${wire.targetNodeId}.${wire.targetPortId}`).sort();
/** Press the filter's output, in its own card. */
const grabOutput = () => {
    render(<NodeWrapper node={shown('fx')} />);
    act(() => void fireEvent.mouseDown(document.querySelector<HTMLElement>('[data-port-id="audio:out"]')!, { button: 0 }));
};
const press = (socket: string) => act(() => void fireEvent.mouseDown(screen.getByTestId(socket), { button: 0 }));
const letGo = (socket: string) => act(() => void fireEvent.mouseUp(screen.getByTestId(socket)));

describe('U5 — outputs fan out', () => {
    /** Everything the live region was asked to say during a test. */
    let spoken: string[] = [];
    let unsubscribe: (() => void) | null = null;

    beforeEach(() => {
        useCanvasStore.setState({ isConnecting: false, connectingFrom: null, pendingDisconnect: null, hoverTarget: null });
        spoken = [];
        unsubscribe = subscribeAnnounce((message) => spoken.push(message));
    });
    afterEach(() => {
        unsubscribe?.();
        closePatch();
    });

    it('grabbing a CONNECTED output starts a new cable and keeps the old one', async () => {
        await rig('wire fx.audio -> out.audio');
        grabOutput();
        // No pending disconnect is armed on an output.
        expect(useCanvasStore.getState().isConnecting).toBe(true);
        expect(useCanvasStore.getState().pendingDisconnect).toBeNull();

        render(<NodeWrapper node={shown('mix')} />);
        letGo('mix:a');
        await settled();
        expect(cables()).toEqual(['fx.audio:out > mix.a', 'fx.audio:out > out.audio']);
    });

    it('grabbing a CONNECTED input and dropping on another input MOVES the cable, says so, and is one undo', async () => {
        await rig('wire fx.audio -> out.audio');
        render(<><NodeWrapper node={shown('out')} /><NodeWrapper node={shown('mix')} /></>);
        press('speaker:audio');
        expect(useCanvasStore.getState().pendingDisconnect).toBe('out.audio');
        letGo('mix:a');
        // Said at once, before the engine has answered.
        expect(spoken.join(' ')).toMatch(/^Moved cable from .+ to .+/);
        expect(useCanvasStore.getState().isConnecting).toBe(false);

        await settled();
        expect(cables()).toEqual(['fx.audio:out > mix.a']);
        expect(useHistoryStore.getState().cursor).toBe(1);
        act(() => useHistoryStore.getState().undo());
        await settled();
        expect(cables()).toEqual(['fx.audio:out > out.audio']);
    });

    /*
     * RG-01 — a "move" that did not happen must not be announced as one: one
     * output already feeds both the grabbed input and the target.
     */
    it('refuses honestly when the cable is already where it is being dropped', async () => {
        const { engine } = await rig('wire fx.audio -> out.audio', 'wire fx.audio -> mix.a');
        render(<><NodeWrapper node={shown('out')} /><NodeWrapper node={shown('mix')} /></>);
        const heard = engine.heard.length;
        press('speaker:audio');
        letGo('mix:a');
        await settled();

        expect(cables()).toEqual(['fx.audio:out > mix.a', 'fx.audio:out > out.audio']);
        // Nothing asked for, nothing recorded: Ctrl+Z still points at the previous edit.
        expect(engine.heard.slice(heard).filter(({ line }) => /wire/.test(line))).toEqual([]);
        expect(useHistoryStore.getState().cursor).toBe(0);
        expect(spoken).toContain('That cable is already there.');
        expect(spoken.join(' ')).not.toMatch(/Moved cable/);
    });

    /* 1C-05 — the pointer and the keyboard get the same answer (`keyboardConnect.test.tsx`). */
    it('refuses a card wired to itself and two outputs, and asks the engine for neither', async () => {
        const { engine } = await rig();
        const heard = engine.heard.length;
        grabOutput();
        act(() => void fireEvent.mouseUp(document.querySelector<HTMLElement>('[data-port-id="audio"]')!));
        expect(spoken).toContain('A card cannot be wired to itself.');

        grabOutput();
        render(<NodeWrapper node={shown('mix')} />);
        letGo('mix:audio');
        expect(spoken).toContain('Two outputs cannot connect. Reach for an input.');
        await settled();
        expect(cables()).toEqual([]);
        expect(engine.heard.slice(heard).filter(({ line }) => /wire/.test(line))).toEqual([]);
    });
});
