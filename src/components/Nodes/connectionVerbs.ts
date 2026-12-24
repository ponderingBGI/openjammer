/**
 * The two connection VERBS — begin a cable, land a cable — as functions.
 *
 * The card's pointer handlers and the canvas's keyboard route both call them,
 * so there is ONE opinion about what is legal and one set of words for it. The
 * keyboard once had rules of its own: it refused a card wired to itself while
 * the same drag with a pointer made the loop.
 *
 * Everything here RE-READS the stores at call time (mutation discipline) and
 * touches no React state, so it is callable from a handler, an effect, or a test.
 */

import type { GraphNode } from '../../engine/types';
import { nodeName } from '../../engine/registry';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { landings } from './landing';

/**
 * What a landing did, in words the caller can speak.
 *
 * `ok: false` always carries a REASON. A refusal that says nothing is
 * indistinguishable from a broken key (or a broken mouse), which is the whole
 * complaint HA-07 makes about this app.
 */
type ConnectionResult =
    | { ok: true; announcement?: string }
    | { ok: false; reason: string };

/** The words on a card, for a sentence about it. */
function cardName(nodeId: string): string {
    const node = useGraphStore.getState().nodes.get(nodeId);
    return node ? nodeName(node) : 'a card';
}

/**
 * Pick up a cable at `portId`, or start a new one there.
 *
 * U5 — OUTPUTS FAN OUT. The pending-disconnect lookup is ASYMMETRIC, and that is
 * the topology rather than a special case: an input end is where a cable is
 * taken in hand (of several that add up there, `cable`, or else the last one plugged in), while
 * an output end is a fan-out point with no cardinality at all. It used to be symmetric, so grabbing an output always
 * MOVED its cable and never added a second one — measured on the shipping build
 * as six connections before and six after, with the speaker silently unfed. One
 * output feeding two places is not an advanced trick; it is how a player sends
 * the same voice to the speaker and to a looper.
 */
export function beginConnectionFrom(node: GraphNode, portId: string, cable?: string): void {
    const canvas = useCanvasStore.getState();
    if (canvas.isConnecting) return;

    const port = node.ports.find((p) => p.id === portId);
    let pendingDisconnectId: string | undefined;
    if (port && port.direction !== 'output') {
        const there = Array.from(useGraphStore.getState().connections.values()).filter(
            (conn) => conn.targetNodeId === node.id && conn.targetPortId === portId,
        );
        const existing = there.find((conn) => conn.id === cable) ?? there.at(-1);
        if (existing) pendingDisconnectId = existing.id;
    }
    canvas.startConnecting(node.id, portId, pendingDisconnectId);
}

/**
 * Land the cable (or cables) in the hand on `node`: on its socket `portId`, or
 * in the one that fits when it was let go beside it (`landing.ts`).
 *
 * A cable that was pulled out of an input keeps its other end: on an input it
 * is moved there, on an output that fits it hangs from that one instead. One
 * edit, one step of undo.
 *
 * Returns a {@link ConnectionResult} and says nothing itself. A refusal leaves
 * the cable in the hand: a mouse has let go and its gesture is over, but `Enter`
 * let go of nothing, and the next socket can be tried.
 */
export function completeConnectionAt(node: GraphNode, portId?: string): ConnectionResult {
    const canvas = useCanvasStore.getState();
    const sources = canvas.connectingFrom;
    if (!canvas.isConnecting || !sources) return { ok: false, reason: 'No cable in hand.' };

    // Released on the port the drag started from: keep the cable in hand, so a
    // CLICK on a port arms it and a second click elsewhere lands it.
    if (sources.length === 1 && sources[0]!.nodeId === node.id && sources[0]!.portId === portId) return { ok: true };

    let landed = 0;
    let said: string | undefined;
    let refusal: string | undefined;
    for (const { held: { from, to: pulled, wire }, to } of landings(node, portId)) {
        const port = node.ports.find((one) => one.id === to);
        if (!to || !port) {
            const end = (from ?? pulled)!;
            const name = useGraphStore.getState().nodes.get(end.nodeId)?.ports.find((one) => one.id === end.portId)?.name ?? 'this cable';
            refusal ??= end.nodeId === node.id ? 'A card cannot be wired to itself.' : `${cardName(node.id)} has no ${from ? 'input' : 'output'} for ${name}.`;
            continue;
        }
        const graph = useGraphStore.getState();
        const here = { nodeId: node.id, portId: to };
        const [source, target] = port.direction === 'input' ? [from!, here] : [here, pulled!];
        // Asked of the wires before the edit: the engine answers later.
        const there = [...graph.connections.values()].some((conn) =>
            conn.sourceNodeId === source.nodeId && conn.sourcePortId === source.portId && conn.targetNodeId === target.nodeId && conn.targetPortId === target.portId);
        if (there) said = 'That cable is already there.';
        else {
            const wired = wire
                ? graph.reconnectConnection(wire.id, source.nodeId, source.portId, target.nodeId, target.portId)
                : graph.addConnection(source.nodeId, source.portId, target.nodeId, target.portId);
            if (!wired) {
                refusal ??= `${cardName(source.nodeId)} cannot connect to ${port.name}.`;
                continue;
            }
            if (wire && port.direction === 'input') said = `Moved cable from ${cardName(wire.targetNodeId)} to ${cardName(node.id)}`;
        }
        landed += 1;
    }
    if (!landed) return { ok: false, reason: refusal ?? 'No cable in hand.' };
    canvas.stopConnecting();
    return { ok: true, ...(said ? { announcement: said } : {}) };
}
