/**
 * W5-P6 — the utility / IO faceplates.
 *
 * Four things the redesign is only allowed to claim if they are pinned:
 *  1. The Speaker's meter and dB readout are DOM writes, not React state.
 *  2. The Speaker's device picker is reachable and operable from the keyboard.
 *  3. Renaming a panel port is ONE undo step — the visible name and the
 *     `portLabels` metadata revert together (UI-032).
 *  4. A refused action draws the shared feedback class AND says why in an
 *     aria-live region (UI-029). Colour is never the only carrier.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePatch, GROUP, openPatch, settled, shown, showPatch } from '../../../core/__tests__/corePatch';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useCanvasStore } from '../../../store/canvasStore';
import { useUIFeedbackStore } from '../../../store/uiFeedbackStore';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreLive } from '../../../core/coreLiveStore';

/** The shared frame writer, captured so a level can be pushed synchronously. */
let levelWriter: ((levels: ReadonlyMap<string, number>) => void) | null = null;

vi.mock('../../Arrangement/timelineSignalLevels', () => ({
    setTimelineLevelSource: () => undefined,
    registerTimelineLevelWriter: (write: (levels: ReadonlyMap<string, number>) => void) => {
        levelWriter = write;
        return () => { levelWriter = null; };
    },
}));

const { SpeakerNode } = await import('../SpeakerNode');
const { OutputPanelNode } = await import('../OutputPanelNode');
const { MathNode } = await import('../MathNode');

beforeEach(() => {
    useCanvasStore.setState({ isConnecting: false, connectingFrom: null, pendingDisconnect: null, hoverTarget: null });
    useUIFeedbackStore.setState({ flashingNodes: new Map() });
    levelWriter = null;
    Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
            enumerateDevices: vi.fn().mockResolvedValue([
                { deviceId: 'default', kind: 'audiooutput', label: 'Default Output', groupId: '' },
                { deviceId: 'iface', kind: 'audiooutput', label: 'Focusrite Scarlett', groupId: '' },
                { deviceId: 'mic-a', kind: 'audioinput', label: 'Built-in Mic', groupId: '' },
            ]),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        },
    });
});

afterEach(() => {
    cleanup();
    closePatch();
    useCoreRuntime.setState({ binding: null });
    useCoreLive.setState({ audio: null });
    vi.clearAllMocks();
});

describe('Speaker faceplate', () => {
    it('writes the level to a custom property and the dB readout to a text node — never to state', () => {
        showPatch(['node out audio.out']);
        const { container } = render(<SpeakerNode node={shown('out')} />);

        const meter = container.querySelector<HTMLElement>('.oj-meter')!;
        const readout = container.querySelector<HTMLElement>('.speaker-db')!;
        expect(meter).not.toBeNull();
        expect(readout.textContent).toContain('dB');

        // A level arrives on the shared frame. Nothing re-renders; the DOM moves.
        act(() => { levelWriter?.(new Map([['out', 0.5]])); });
        const signal = Number(meter.style.getPropertyValue('--oj-meter-signal'));
        expect(signal).toBeGreaterThan(0.85);
        expect(signal).toBeLessThanOrEqual(1);
        expect(readout.textContent).toBe('-6.0 dB');

        // Silence reads as silence, not as "0.0".
        act(() => { levelWriter?.(new Map([['out', 0]])); });
        expect(Number(meter.style.getPropertyValue('--oj-meter-signal'))).toBe(0);
        expect(readout.textContent).toBe('-∞ dB');
    });

    it('turns the LEVEL knob from the keyboard, as one step of undo', async () => {
        await openPatch(['node out audio.out']);
        render(<SpeakerNode node={shown('out')} />);
        const volume = () => (shown('out').data as { volume: number }).volume;
        const before = volume();

        const knob = screen.getByRole('slider', { name: 'LEVEL' });
        expect(knob).toHaveProperty('tabIndex', 0);
        act(() => { fireEvent.keyDown(knob, { key: 'ArrowDown' }); });
        act(() => { fireEvent.keyDown(knob, { key: 'ArrowDown' }); });
        // Leaving the knob ends the burst of keys.
        act(() => { fireEvent.blur(knob); });
        await settled();
        expect(useHistoryStore.getState().cursor).toBe(1);
        expect(volume()).toBeLessThan(before);
        act(() => { useHistoryStore.getState().undo(); });
        await settled();
        expect(volume()).toBe(before);
    });

    it('offers the output route as a listbox', async () => {
        showPatch(['node out audio.out']);
        // The route is the engine's: it is offered while an engine plays.
        useCoreRuntime.setState({ binding: { session: { devices: async () => ({ outputs: [], inputs: [] }), past: async () => null } } as never });
        useCoreLive.setState({ audio: {} as never });
        render(<SpeakerNode node={shown('out')} />);

        const trigger = await screen.findByRole('combobox', { name: 'out output device' });
        expect(trigger.getAttribute('aria-expanded')).toBe('false');
        act(() => { fireEvent.keyDown(trigger, { key: 'ArrowDown' }); });
        expect(trigger.getAttribute('aria-expanded')).toBe('true');
        expect(await screen.findByRole('listbox', { name: 'out output device' })).not.toBeNull();
    });

    it('mute is one reversible step and silences the meter', async () => {
        await openPatch(['node out audio.out']);
        const { container, rerender } = render(<SpeakerNode node={shown('out')} />);
        const muted = () => (shown('out').data as { isMuted?: boolean }).isMuted;

        act(() => { fireEvent.click(screen.getByRole('button', { name: 'Mute speaker' })); });
        await settled();
        expect(muted()).toBe(true);

        rerender(<SpeakerNode node={shown('out')} />);
        act(() => { levelWriter?.(new Map([['out', 0.9]])); });
        const meter = container.querySelector<HTMLElement>('.oj-meter')!;
        expect(Number(meter.style.getPropertyValue('--oj-meter-signal'))).toBe(0);

        act(() => { useHistoryStore.getState().undo(); });
        await settled();
        expect(muted()).toBe(false);
    });
});

/*
 * A group's ports are its kind's, which the fake engine cannot rename: what the
 * store and the engine make of `renamePort`, undo included, is in
 * `core/__tests__/groupsFlow.ts`.
 */
describe('Port panel', () => {
    beforeEach(() => showPatch(['node group group.1'], [GROUP]));

    it('renames through the panel UI in one gesture', () => {
        const asked: string[] = [];
        const old = useGraphStore.getState();
        useGraphStore.setState({
            beginGesture: () => void asked.push('begin'),
            renamePort: (nodeId, portId, name) => void asked.push(`${nodeId} ${portId} ${name}`),
            endGesture: () => void asked.push('end'),
        });
        try {
            render(<OutputPanelNode node={shown('group/:outputs')} />);
            // The row's name rests as an EditableLabel; double-click opens the field.
            const rename = (name: string) => {
                act(() => { fireEvent.doubleClick(screen.getByText('audio')); });
                const input = screen.getByRole('textbox');
                act(() => { fireEvent.change(input, { target: { value: name } }); });
                act(() => { fireEvent.keyDown(input, { key: 'Enter' }); });
            };
            rename('wet');
            expect(asked).toEqual(['begin', 'group/:outputs audio wet', 'end']);
            // The same name again is no edit.
            rename('audio');
            expect(asked).toHaveLength(3);
        } finally {
            useGraphStore.setState({ beginGesture: old.beginGesture, renamePort: old.renamePort, endGesture: old.endGesture });
        }
    });

    it('starts a connection from every socket with the keyboard, the empty one too', () => {
        const node = shown('group/:outputs');
        const started: string[] = [];
        const { container } = render(<OutputPanelNode node={node} handlePortMouseDown={(portId) => started.push(portId)} />);
        for (const port of node.ports) act(() => { fireEvent.keyDown(container.querySelector<HTMLElement>(`[data-port-id="${port.id}"]`)!, { key: 'Enter' }); });
        expect(started).toEqual(node.ports.map((port) => port.id));
        expect(started).toHaveLength(2);
    });
});

describe('Refusal feedback', () => {
    it('draws the shared class and says why in an aria-live region', () => {
        showPatch(['node mix audio.mix']);
        const node = shown('mix');

        const { container, rerender } = render(<MathNode node={node} />);
        const card = container.querySelector('.math-node')!;
        const live = container.querySelector('[aria-live="polite"]')!;
        expect(card.classList.contains('deletion-attempted')).toBe(false);
        expect(live.textContent).toBe('');

        act(() => { useUIFeedbackStore.getState().flashNode('mix'); });
        rerender(<MathNode node={node} />);

        expect(container.querySelector('.math-node')!.classList.contains('deletion-attempted')).toBe(true);
        expect(container.querySelector('[aria-live="polite"]')!.textContent).toMatch(/cannot be entered/i);
    });

    it('flips the operation with the segmented control, keeping every socket', async () => {
        await openPatch(['node mix audio.mix']);
        const before = shown('mix');
        const { rerender } = render(<MathNode node={before} />);

        act(() => { fireEvent.click(screen.getByRole('tab', { name: 'Subtract' })); });
        await settled();
        const after = shown('mix');
        expect(after.type).toBe('subtract');
        expect(after.ports.map((p) => p.id)).toEqual(before.ports.map((p) => p.id));

        rerender(<MathNode node={after} />);
        act(() => { useHistoryStore.getState().undo(); });
        await settled();
        expect(shown('mix').type).toBe('add');
    });
});
