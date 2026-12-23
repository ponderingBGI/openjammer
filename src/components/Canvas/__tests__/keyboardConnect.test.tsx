/**
 * U8 / HA-02 — a keyboard-only player can wire a rig.
 *
 * Measured before this: 0 of 84 ports tabbable and 42 of 42 with no role and no
 * name, so a keyboard-only session could build a rig's cards from Ctrl+K and had
 * NO route to connect any of them — no shortcut, no palette command, no menu
 * item, and the documented fallback (the agent) is desktop-only.
 * `docs/shell.md` recorded this as an open product decision; U8 closes it.
 *
 * The law under test: ONE roving tab stop per card (not one per port — the piano
 * roll already learned what 128 stops feels like), Arrow keys to walk that card's
 * sockets, Enter to arm, Enter on a compatible socket to land, Escape to drop.
 * Landing goes through the same verb the pointer uses (`connectionVerbs.ts`), here
 * on a served patch.
 */

import { act, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeCanvas } from '../NodeCanvas';
import { LiveAnnouncer } from '../../../a11y/LiveAnnouncer';
import { useCanvasStore } from '../../../store/canvasStore';
import { useGraphStore } from '../../../store/graphStore';
import { closePatch, openPatch, settled, shown } from '../../../core/__tests__/corePatch';
import { useHistoryStore } from '../../../store/historyStore';
import { resolveKeydown } from '../../../keymap/arbiter';


class ResizeObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
}

const socket = (nodeId: string, portId: string) =>
    document.querySelector<HTMLElement>(`.oj-port[data-node-id="${nodeId}"][data-port-id="${portId}"]`)!;

/** What the one polite live region is saying right now. */
const live = () => document.querySelector('[data-history-live]')?.textContent ?? '';

const portsOf = (nodeId: string) =>
    Array.from(document.querySelectorAll<HTMLElement>(`.oj-port[data-node-id="${nodeId}"]`));

describe('keyboard connect', () => {
    beforeEach(() => {
        vi.stubGlobal('ResizeObserver', ResizeObserverStub);
        useCanvasStore.getState().resetView();
        useCanvasStore.setState({ isConnecting: false, connectingFrom: null, pendingDisconnect: null });
    });

    afterEach(() => {
        closePatch();
        vi.unstubAllGlobals();
    });

    async function twoCards() {
        await openPatch(['node a audio.filter', 'node b audio.filter', 'layout node a place x=0 y=0', 'layout node b place x=400 y=0']);
        render(<><NodeCanvas /><LiveAnnouncer /></>);
        const port = (id: string, portId: string) => shown(id).ports.find((p) => p.id === portId)!;
        return { aId: 'a', bId: 'b', aOut: port('a', 'audio:out'), aIn: port('a', 'audio'), bIn: port('b', 'audio') };
    }

    it('gives each card exactly one tab stop, and every socket a name', async () => {
        const { aId, bId } = await twoCards();
        for (const nodeId of [aId, bId]) {
            const ports = portsOf(nodeId);
            expect(ports.length).toBeGreaterThan(1);
            expect(ports.filter((el) => el.tabIndex === 0)).toHaveLength(1);
            for (const el of ports) {
                expect(el.getAttribute('role')).toBe('button');
                expect(el.getAttribute('aria-label')).toMatch(/drag to connect|empty slot/i);
            }
        }
    });

    it('Arrow keys move the tab stop between one card’s sockets', async () => {
        const { aId } = await twoCards();
        const ports = portsOf(aId);
        const first = ports.find((el) => el.tabIndex === 0)!;
        act(() => { first.focus(); fireEvent.keyDown(first, { key: 'ArrowDown' }); });

        const stops = portsOf(aId).filter((el) => el.tabIndex === 0);
        expect(stops).toHaveLength(1);
        expect(stops[0]).not.toBe(first);
        expect(document.activeElement).toBe(stops[0]);
    });

    it('Enter arms a socket, Enter on a compatible socket lands the cable', async () => {
        const { aId, bId, aOut, bIn } = await twoCards();

        act(() => { fireEvent.keyDown(socket(aId, aOut.id), { key: 'Enter' }); });
        expect(useCanvasStore.getState().isConnecting).toBe(true);
        // The armed socket is painted the same way the pointer path paints it.
        expect(socket(aId, aOut.id).hasAttribute('data-armed')).toBe(true);

        act(() => { fireEvent.keyDown(socket(bId, bIn.id), { key: 'Enter' }); });
        expect(useCanvasStore.getState().isConnecting).toBe(false);
        await settled();

        const wired = Array.from(useGraphStore.getState().connections.values());
        expect(wired).toHaveLength(1);
        expect(wired[0]).toMatchObject({ sourceNodeId: aId, targetNodeId: bId, targetPortId: bIn.id });
        // ...and it is one entry on the shared history, so Ctrl+Z reaches it.
        expect(useHistoryStore.getState().cursor).toBeGreaterThan(0);
    });

    it('refuses a card that takes nothing of it, without wiring anything', async () => {
        await openPatch(['node a audio.filter', 'node b keys.in', 'layout node a place x=0 y=0', 'layout node b place x=400 y=0']);
        render(<><NodeCanvas /><LiveAnnouncer /></>);

        act(() => { fireEvent.keyDown(socket('a', 'audio:out'), { key: 'Enter' }); });
        act(() => { fireEvent.keyDown(socket('b', 'notes'), { key: 'Enter' }); });
        await settled();

        expect(useGraphStore.getState().connections.size).toBe(0);
        expect(live()).toContain('has no input for');
        // Still armed — a refusal drops the target, never the cable in hand.
        expect(useCanvasStore.getState().isConnecting).toBe(true);
    });

    /*
     * 1C-05 — ONE opinion about what is legal.
     *
     * The pointer and the keyboard ask the same verb, so both refuse this the
     * same way (`outputFanOut.test.tsx` has the pointer's half).
     */
    it('refuses a self-wire the same way the pointer does, and says why', async () => {
        const { aId, aOut, aIn } = await twoCards();

        act(() => { fireEvent.keyDown(socket(aId, aOut.id), { key: 'Enter' }); });
        act(() => { fireEvent.keyDown(socket(aId, aIn.id), { key: 'Enter' }); });
        await settled();

        expect(useGraphStore.getState().connections.size).toBe(0);
        expect(document.querySelector('[data-history-live]')?.textContent)
            .toContain('A card cannot be wired to itself');
    });

    it('Escape drops the cable', async () => {
        const { aId, aOut } = await twoCards();
        act(() => { fireEvent.keyDown(socket(aId, aOut.id), { key: 'Enter' }); });
        act(() => { fireEvent.keyDown(socket(aId, aOut.id), { key: 'Escape' }); });
        expect(useCanvasStore.getState().isConnecting).toBe(false);
        expect(socket(aId, aOut.id).hasAttribute('data-armed')).toBe(false);
        expect(live()).toContain('Cable released.');
    });

    /*
     * RG-02 — a cable in the air can be let go from four places, and three of
     * them used to do it in silence. The one that matters most is this: arm a
     * socket, `Tab` away, `Escape`. Focus is no longer on the socket, so the
     * socket-scoped handler never runs and the GLOBAL escape cascade takes it —
     * leaving the live region still saying "…armed. Move to another card's
     * socket…" while the cable was already gone.
     */
    it('says so when the GLOBAL Escape drops an armed cable', async () => {
        const { aId, aOut, bId, bIn } = await twoCards();
        act(() => { fireEvent.keyDown(socket(aId, aOut.id), { key: 'Enter' }); });
        expect(live()).toContain('armed');

        // Focus somewhere that is not the armed socket, then Escape through the
        // arbiter, exactly as `Tab` + `Escape` does.
        act(() => { socket(bId, bIn.id).focus(); });
        act(() => { resolveKeydown(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });

        expect(useCanvasStore.getState().isConnecting).toBe(false);
        expect(live()).toContain('Cable released.');
    });

    /*
     * RG-04 — copy and select-all record no history, so `LiveAnnouncer` can never
     * name them. Two of HA-26's five new pointer verbs answered with nothing.
     */
    it('Copy and Select all answer out loud', async () => {
        const { aId } = await twoCards();
        act(() => useGraphStore.getState().selectNode(aId));
        act(() => { resolveKeydown(new KeyboardEvent('keydown', { key: 'c', ctrlKey: true, bubbles: true })); });
        expect(live()).toContain('Copied 1 node');

        act(() => { resolveKeydown(new KeyboardEvent('keydown', { key: 'a', ctrlKey: true, bubbles: true })); });
        expect(live()).toContain('Selected all 2 nodes');
    });
});
