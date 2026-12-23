/**
 * The two connection VERBS — begin a cable, land a cable — as functions.
 *
 * These bodies used to live inside `NodeWrapper`'s `handlePortMouseDown` /
 * `handlePortMouseUp` closures, which meant the only way to reach them from
 * anywhere else was to impersonate a mouse. U8's keyboard route did exactly
 * that: it dispatched a real `MouseEvent` at the socket so the card's own
 * handler would run. That got the RIGHT answer for the right reason — this is a
 * 150-line accretion (ghost ports becoming real ports, an instrument growing
 * inputs for a multi-source drop, the pending reconnect resolving, the
 * `beginGesture`/`endGesture` bracket that makes all of it one `Ctrl+Z`) and a
 * second keyboard implementation of it would be a second set of bugs forever —
 * but it shared the wrong thing. The seam is the VERB, not the event.
 *
 * So the bodies live here, the pointer handlers are two lines of event plumbing
 * around them, and the keyboard calls the same functions directly. No synthetic
 * events, byte-identical behaviour, and — the part that actually failed review —
 * ONE opinion about what is legal. The keyboard used to carry a private
 * pre-flight refusal set, which made it a second opinion: it refused a card
 * wiring to itself while the identical pointer drag created the loop. That rule
 * now lives in `graphStore.addConnection`, where both routes read it, and
 * `completeConnectionAt` reports the store's answer instead of pre-judging it.
 *
 * Everything here RE-READS the stores at call time (mutation discipline) and
 * touches no React state, so it is callable from a handler, an effect, or a test.
 */

import type { GraphNode } from '../../engine/types';
import { canConnect, resolveNodeDefinition } from '../../engine/registry';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';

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
    return node ? resolveNodeDefinition(node).name : 'a card';
}

/**
 * Pick up a cable at `portId`, or start a new one there.
 *
 * U5 — OUTPUTS FAN OUT. The pending-disconnect lookup is ASYMMETRIC, and that is
 * the topology rather than a special case: a cable is uniquely identified by its
 * INPUT end (an audio input holds exactly one, enforced in
 * `graphStore.addConnection`), while an output end is a fan-out point with no
 * cardinality at all. It used to be symmetric, so grabbing an output always
 * MOVED its cable and never added a second one — measured on the shipping build
 * as six connections before and six after, with the speaker silently unfed. One
 * output feeding two places is not an advanced trick; it is how a player sends
 * the same voice to the speaker and to a looper.
 */
export function beginConnectionFrom(node: GraphNode, portId: string): void {
    const canvas = useCanvasStore.getState();
    if (canvas.isConnecting) return;

    const port = node.ports.find((p) => p.id === portId);
    let pendingDisconnectId: string | undefined;
    if (port && port.direction !== 'output') {
        const existing = Array.from(useGraphStore.getState().connections.values()).find(
            (conn) => conn.targetNodeId === node.id && conn.targetPortId === portId,
        );
        if (existing) pendingDisconnectId = existing.id;
    }
    canvas.startConnecting(node.id, portId, pendingDisconnectId);
}

/**
 * Land the cable (or cables) in the air on `portId` of `node`.
 *
 * Returns a {@link ConnectionResult} rather than announcing anything itself:
 * this module has no opinion about live regions, and both call sites want the
 * same words.
 */
export function completeConnectionAt(node: GraphNode, portId: string): ConnectionResult {
    const canvas = useCanvasStore.getState();
    if (!canvas.isConnecting || !canvas.connectingFrom) return { ok: false, reason: 'No cable in hand.' };

    const sources = Array.isArray(canvas.connectingFrom) ? canvas.connectingFrom : [canvas.connectingFrom];

    // Released on the port the drag started from: keep the cable in hand, so a
    // CLICK on a port arms it and a second click elsewhere lands it.
    if (sources.length === 1 && sources[0].nodeId === node.id && sources[0].portId === portId) {
        return { ok: true };
    }

    const graph = useGraphStore.getState();

    /*
     * U5's COMPENSATING GESTURE (1C-02) — moving a cable's destination.
     *
     * With the output grab now fanning out, the documented way to MOVE a cable is
     * to grab it at its input end. Measured at gate time, that gesture did
     * nothing at all: the drag's source is an input, the drop target is an input,
     * and `addConnection(input, input)` is refused by `canConnect`'s
     * same-direction rule — so the most natural DAW gesture in the app failed
     * silently, which is the exact failure mode the audit indicts.
     *
     * The cable's far end is the thing that has to travel. When an input-grab
     * armed a pending disconnect and the drop is on another input, reconnect that
     * cable's SOURCE to the new destination. One `reconnectConnection`, one undo
     * entry, and the sentence in `docs/shell.md` becomes true.
     */
    const targetPortNow = node.ports.find((p) => p.id === portId);
    const pendingId = canvas.pendingDisconnect;
    if (
        pendingId
        && sources.length === 1
        && targetPortNow
        && targetPortNow.direction === 'input'
    ) {
        const grabbed = graph.nodes.get(sources[0].nodeId)?.ports.find((p) => p.id === sources[0].portId);
        const cable = graph.connections.get(pendingId);
        if (grabbed?.direction === 'input' && cable) {
            // Dropped back on the socket it came from. Nothing failed and nothing
            // changed, so the gesture is over — but silence here reads exactly
            // like a broken drop, so it says what happened.
            if (cable.targetNodeId === node.id && cable.targetPortId === portId) {
                canvas.stopConnecting();
                return { ok: true, announcement: 'That cable is already there.' };
            }
            /*
             * Asked of the wires BEFORE the move, not read back after it: the
             * engine answers later, so right after asking the store still shows
             * the cable where it was. An output that already feeds this input
             * has nothing to move, and must not be announced as a move (RG-01).
             */
            const there = [...graph.connections.values()].some((conn) =>
                conn.sourceNodeId === cable.sourceNodeId && conn.sourcePortId === cable.sourcePortId
                && conn.targetNodeId === node.id && conn.targetPortId === portId);
            // No `stopConnecting()` on a refusal: the cable stays in hand and the
            // CALLER decides whether its gesture is over, as everywhere else here.
            if (there) return { ok: false, reason: 'That cable is already there.' };
            const source = { nodeId: cable.sourceNodeId, portId: cable.sourcePortId };
            const against = ruleAgainst(source, node, targetPortNow);
            if (against) return { ok: false, reason: against };
            const from = cardName(cable.targetNodeId);
            const to = cardName(node.id);
            if (!graph.reconnectConnection(pendingId, source.nodeId, source.portId, node.id, portId)) {
                return { ok: false, reason: `${cardName(source.nodeId)} cannot connect to ${targetPortNow.name}.` };
            }
            canvas.stopConnecting();
            return { ok: true, announcement: `Moved cable from ${from} to ${to}` };
        }
    }

    /*
     * There is no `ghost-input-` branch here any more, and that is a REMOVAL, not
     * an omission (RG-05).
     *
     * The port ids it matched are emitted by nothing. `git grep ghost-input-` at
     * `HEAD` and across the working tree hits only the two lines that consumed
     * them and one test that synthesised the id itself; no faceplate produces
     * one. The live "always one empty port" affordance is `PortPanelNode`'s
     * `empty-…` socket (`PortPanelNode.tsx:257-280`), which is a real port on the
     * node and takes the ordinary path below — measured on the jam rig, whose
     * instrument exposes `input-panel-…:empty-…`.
     *
     * So roughly fifty lines — an index parse, a port-growth loop, a
     * `beginGesture`/`endGesture` bracket and a two-way `targetPort` lookup —
     * existed to serve one mock. Carrying it across verbatim was right for the
     * refactor; keeping it now is not (agents.md value #8: every production line
     * is used). Its test went with it. If the `empty-…` affordance ever wants
     * growth-on-drop, that is the branch to write, against the ids the app
     * actually emits.
     */
    {
        const updatedNode = useGraphStore.getState().nodes.get(node.id) ?? node;
        const targetPort = updatedNode.ports.find((p) => p.id === portId);
        if (!targetPort) return { ok: false, reason: 'That socket is gone.' };

        const pendingDisconnect = useCanvasStore.getState().pendingDisconnect;

        let made = 0;
        let refusal: string | null = null;
        sources.forEach((source, index) => {
            const against = ruleAgainst(source, node, targetPort);
            if (against) {
                refusal ??= against;
                return;
            }
            const store = useGraphStore.getState();
            const wired = targetPort.direction === 'input'
                ? (pendingDisconnect && index === 0
                    ? store.reconnectConnection(pendingDisconnect, source.nodeId, source.portId, node.id, portId)
                    : store.addConnection(source.nodeId, source.portId, node.id, portId))
                : (pendingDisconnect && index === 0
                    ? store.reconnectConnection(pendingDisconnect, node.id, portId, source.nodeId, source.portId)
                    : store.addConnection(node.id, portId, source.nodeId, source.portId));

            if (wired) made += 1;
            else refusal ??= `${cardName(source.nodeId)} cannot connect to ${targetPort.name}.`;
        });

        /*
         * A REFUSAL LEAVES THE CABLE IN HAND. It is the caller that decides
         * whether the gesture is over, because the two routes genuinely differ
         * there and this is the one place that difference is legitimate: a mouse
         * drop happened with the button coming up, so its gesture has ended
         * whatever the answer; a keyboard `Enter` released nothing, so the player
         * should be able to try the next socket without re-arming.
         */
        if (made > 0 || !refusal) useCanvasStore.getState().stopConnecting();
        if (made === 0 && refusal) return { ok: false, reason: refusal };
        return { ok: true };
    }
}

/**
 * Why this cable cannot be made, in the player's words; null when nothing here
 * speaks against it. Both routes ask, the pointer and the keyboard.
 *
 * Asked before the store: the engine has the last word, but its answer comes
 * after the hand has let go, too late to keep the cable in it and say why.
 */
function ruleAgainst(
    source: { nodeId: string; portId: string },
    node: GraphNode,
    targetPort: GraphNode['ports'][number],
): string | null {
    const sourcePort = useGraphStore.getState().nodes.get(source.nodeId)?.ports.find((p) => p.id === source.portId);
    if (!sourcePort) return 'That socket is gone.';
    if (source.nodeId === node.id) return 'A card cannot be wired to itself.';
    if (sourcePort.direction === targetPort.direction) {
        return targetPort.direction === 'input'
            ? 'Two inputs cannot connect. Reach for an output.'
            : 'Two outputs cannot connect. Reach for an input.';
    }
    return canConnect(sourcePort, targetPort) ? null : `${sourcePort.name} cannot connect to ${targetPort.name}.`;
}
