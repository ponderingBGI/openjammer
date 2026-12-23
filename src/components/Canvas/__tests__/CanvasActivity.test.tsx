/**
 * The canvas behind another surface lets its effects go: what a face starts
 * ends when the canvas hides. A control waiting to be learned stops waiting,
 * a key held with the pointer is let go.
 */

import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { installCoreKeys, useCoreKeys } from '../../../core/coreKeys';
import type { CoreSession } from '../../../core/CoreSession';
import type { GraphNode } from '../../../engine/types';
import { ControllerPanel } from '../../Nodes/CoreControllerPanel';
import { PlayPanel } from '../../Nodes/CoreLiveFaces';
import { CanvasActivity } from '../CanvasActivity';

// A served patch: a page of the engine in the page learns no controls.
beforeEach(() => window.history.replaceState(null, '', '/?core=1'));

afterEach(() => {
    cleanup();
    window.history.replaceState(null, '', '/');
    useCoreRuntime.setState({ binding: null, hub: null });
});

const node = (id: string, data: Record<string, unknown> = {}) => ({ id, type: 'core', position: { x: 0, y: 0 }, data }) as unknown as GraphNode;

function track(log: string[]) {
    function Node() {
        useEffect(() => {
            log.push('on');
            return () => { log.push('off'); };
        }, []);
        return null;
    }
    return Node;
}

function shownThenHidden(): string[] {
    const log: string[] = [];
    const Node = track(log);
    const { rerender } = render(<CanvasActivity shown><Node /></CanvasActivity>);
    rerender(<CanvasActivity shown={false}><Node /></CanvasActivity>);
    return log;
}

describe('the canvas behind another surface', () => {
    it('lets its effects go, and takes them up again when shown', () => {
        const log = shownThenHidden();
        expect(log).toEqual(['on', 'off']);
    });

    it('a control waiting to be learned stops waiting', () => {
        const bindControl = vi.fn(async () => true);
        const binding = { session: { on: () => () => undefined }, bindControl, setInput: vi.fn(async () => true) };
        useCoreRuntime.setState({ binding: binding as never, hub: null });
        const panel = (shown: boolean) => <CanvasActivity shown={shown}><ControllerPanel node={node('m')} /></CanvasActivity>;
        const { container, rerender } = render(panel(true));
        const knob = () => container.querySelector('[data-core-control="k1"]')!;
        fireEvent.click(knob());
        expect(bindControl).toHaveBeenLastCalledWith('m.k1');
        // The engine may bind it while the canvas is hidden; the panel would not hear it.
        rerender(panel(false));
        expect(bindControl).toHaveBeenLastCalledWith('m.k1', false);
        rerender(panel(true));
        expect(knob().getAttribute('aria-pressed')).toBe('false');
    });

    it('a key held with the pointer is let go', () => {
        const sent: string[] = [];
        const session = { note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession;
        const off = installCoreKeys(session, () => null, () => () => undefined);
        try {
            const panel = (shown: boolean) => <CanvasActivity shown={shown}><PlayPanel node={node('keys')} kind="keys.in" /></CanvasActivity>;
            const { container, rerender } = render(panel(true));
            const key = container.querySelector('[data-core-key="60"]')!;
            fireEvent.pointerDown(key, { pointerId: 1 });
            expect(useCoreKeys.getState().down.keys).toEqual([60]);
            act(() => rerender(panel(false)));
            expect(useCoreKeys.getState().down.keys).toBeUndefined();
            expect(sent.at(-1)).toMatch(/off/);
        } finally {
            off();
        }
    });

    it('a typed note held while the surface changes sounds until its key is let go', () => {
        // The core's keys are taken outside the canvas (`installCoreKeys`, from `coreGraph`).
        const sent: string[] = [];
        const session = { note: async (line: string) => (sent.push(line), { ok: true, lines: [], reasons: [] }) } as unknown as CoreSession;
        const off = installCoreKeys(session, () => 'keys', () => () => undefined);
        try {
            const panel = (shown: boolean) => <CanvasActivity shown={shown}><PlayPanel node={node('keys')} kind="keys.in" /></CanvasActivity>;
            const { rerender } = render(panel(true));
            act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', key: 'z', bubbles: true })); });
            const [held] = useCoreKeys.getState().down.keys ?? [];
            expect(held).toBeDefined();
            act(() => rerender(panel(false)));
            expect(useCoreKeys.getState().down.keys).toEqual([held]);
            expect(sent.some((line) => / off /.test(line))).toBe(false);
            act(() => { window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', key: 'z', bubbles: true })); });
            expect(useCoreKeys.getState().down.keys).toBeUndefined();
            expect(sent.at(-1)).toMatch(/off/);
        } finally {
            off();
        }
    });
});
