/**
 * An effect in the hand and the cables of the canvas. Shaken, it comes out of
 * its cable, which closes behind it. Carried over a cable, that parts and runs
 * through it; let go there, it is in. All of it is one step of undo with the
 * move, and the sound goes on (`core/takeOut.ts`).
 */

import { create } from 'zustand';
import { announce } from '../../a11y/announce';
import { parseLeadConnection, splitStoreId } from '../../core/coreGroups';
import { coreParts } from '../../core/coreParts';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import type { Kind } from '../../core/protocol';
import { nodeName } from '../../engine/registry';
import type { Connection, GraphNode, Position } from '../../engine/types';
import { Spring } from '../../motion/spring';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { roomOnCable } from '../../utils/roomOnCable';
import { cardsDrawn } from './cableWays';
import { distanceToLine, pointsAlong } from './nearestCable';
import { Shake } from './shake';

/** One card on its way into a cable. */
export interface IntoCable {
    card: string;
    /** The sockets it takes the cable with. */
    input: string;
    output: string;
    wire: Connection;
    /** The cable as it is drawn (`data-cable`): more wires may lie in it. */
    cable: string;
}

export const useIntoCable = create<{ into: IntoCable | null }>(() => ({ into: null }));

/** A cable that a card has is not let go for a trembling hand: it reaches this much further. */
const HOLDS = 1.3;
/** What was shaken out goes into no cable before it was carried this far, and this many milliseconds are over: the hand still swings. */
const AWAY = 140;
const CALM = 400;
/** A cable is seen on both sides of a card. */
const SEEN = 24;

const kindOf = (node: GraphNode | undefined): Kind | undefined =>
    node && useCoreRuntime.getState().binding?.session.kinds.get(String((node.data as Record<string, unknown>)[CORE_KIND_KEY]));

const cardOf = (id: string) => document.querySelector<HTMLElement>(`[data-canvas-node-root="${CSS.escape(id)}"] .oj-node`);

/** The wires a signal goes through the card `node` with, and its sockets for them; undefined for what is no effect. */
function throughCard(node: GraphNode, wires: Iterable<Connection>) {
    const parts = coreParts()?.cables;
    const passes = parts?.throughOf(kindOf(node));
    const output = passes && node.ports.find((port) => port.direction === 'output' && parts!.portName(port.id) === passes.out.name)?.id;
    if (!passes || !output) return undefined;
    const input = passes.in.name;
    const on = [...wires].filter((wire) => (wire.targetNodeId === node.id && wire.targetPortId === input) || (wire.sourceNodeId === node.id && wire.sourcePortId === output));
    return { input, output, carries: passes.in, on };
}

interface Drawn { wire: Connection; cable: string; line: SVGPathElement }

/** The cables on the canvas that the effect `node` could go into; none when it is in one, or is no effect. */
export function cablesFor(node: GraphNode): { input: string; output: string; cables: Drawn[] } | null {
    const graph = useGraphStore.getState();
    const wires = graph.getConnectionsAtLevel(useCanvasNavigationStore.getState().currentViewNodeId);
    const through = throughCard(node, wires);
    const parts = coreParts()?.cables;
    if (!through || through.on.length || !parts) return null;
    const cables = wires.flatMap((wire): Drawn[] => {
        const from = kindOf(graph.nodes.get(wire.sourceNodeId))?.out.find((port) => port.name === parts.portName(wire.sourcePortId));
        if (from?.flow !== through.carries.flow || from.type !== through.carries.type || parseLeadConnection(wire.id)) return [];
        const drawn = [wire.id, parts.ropeKey(wire)].map((key) => document.querySelector<SVGGElement>(`[data-cable="${CSS.escape(key)}"]`)).find(Boolean);
        const [line, cable] = [drawn?.querySelector<SVGPathElement>('.oj-cable__glow'), drawn?.dataset.cable];
        return line && cable ? [{ wire, cable, line }] : [];
    });
    return { input: through.input, output: through.output, cables };
}

/** Whether a signal goes through the card `node` now. */
export const inACable = (node: GraphNode): boolean => Boolean(throughCard(node, useGraphStore.getState().connections.values())?.on.length);

/** The cable that runs under the middle of a card that waits for one. */
function cableUnder(node: GraphNode, has: IntoCable | null): IntoCable | null {
    const found = cablesFor(node);
    const card = found?.cables.length ? cardOf(node.id) : null;
    if (!found || !card) return null;
    const middle = { x: node.position.x + card.offsetWidth / 2, y: node.position.y + card.offsetHeight / 2 };
    const reach = Math.min(card.offsetWidth, card.offsetHeight) / 2;
    let best: { wire: Connection; cable: string; away: number } | null = null;
    for (const { wire, cable, line } of found.cables) {
        const near = reach * (has?.cable === cable ? HOLDS : 1);
        const box = line.getBBox();
        if (middle.x < box.x - near || middle.x > box.x + box.width + near || middle.y < box.y - near || middle.y > box.y + box.height + near) continue;
        const away = distanceToLine(pointsAlong(line), middle);
        if (away < near && away < (best?.away ?? Infinity)) best = { wire, cable, away };
    }
    return best && { card: node.id, input: found.input, output: found.output, wire: best.wire, cable: best.cable };
}

/** What the hand holds now: its shaking, and where and when it was shaken out. */
let held: { card: string; shake: Shake; loose?: { at: Position; since: number } } | null = null;

const hop = (card: HTMLElement) => {
    const spring = new Spring(0, {
        response: 0.3,
        damping: 0.28,
        rest: 0.02,
        onFrame: (turned) => card.style.setProperty('rotate', `${turned.toFixed(3)}deg`),
        onRest: () => card.style.removeProperty('rotate'),
    });
    spring.to(0, { velocity: 90 });
};

/** It comes out of its cable. */
function comeOut(node: GraphNode): boolean {
    const [binding, parts] = [useCoreRuntime.getState().binding, coreParts()?.cables];
    const through = throughCard(node, useGraphStore.getState().connections.values());
    if (!binding || !parts || !through?.on.length || through.on.some((wire) => parseLeadConnection(wire.id))) return false;
    const { holder, local } = splitStoreId(node.id);
    void binding.applyEdit((model) => parts.looseLines(model, local), 'Take out of its cable', { holder, inGesture: true });
    const card = cardOf(node.id);
    if (card) hop(card);
    announce(`${nodeName(node)} is out of its cable`);
    return true;
}

/** One card was carried to where it is in the store. The cable it goes into there; `null` while it was only now shaken out, and goes nowhere yet. */
export function carriedTo(id: string): { into: IntoCable | null } | null {
    const node = useGraphStore.getState().nodes.get(id);
    if (!node) return { into: null };
    if (held?.card !== id) held = { card: id, shake: new Shake() };
    const { zoom } = useCanvasStore.getState();
    const now = performance.now();
    const at = { x: node.position.x * zoom, y: node.position.y * zoom };
    if (held.shake.to(at, now) && comeOut(node)) held.loose = { at, since: now };
    if (held.loose) {
        if (now - held.loose.since < CALM || Math.hypot(at.x - held.loose.at.x, at.y - held.loose.at.y) < AWAY) return null;
        held.loose = undefined;
    }
    return { into: cableUnder(node, useIntoCable.getState().into) };
}

/** Let go: with `join`, into the cable it is over. Whether it went into one. */
export function letGoIntoCable(join: boolean): boolean {
    held = null;
    const { into } = useIntoCable.getState();
    const [binding, parts] = [useCoreRuntime.getState().binding, coreParts()?.cables];
    if (!into) return false;
    if (!join || !binding || !parts) {
        useIntoCable.setState({ into: null });
        return false;
    }
    standBetween(into);
    const [{ holder, local }, wire] = [splitStoreId(into.card), splitStoreId(into.wire.id)];
    // It is drawn in the cable until it is in it, or could not go in.
    const settled = () => { if (useIntoCable.getState().into === into) useIntoCable.setState({ into: null }); };
    void binding.applyEdit((model) => parts.spliceLines(model, local, wire.local), 'Put into a cable', { holder, inGesture: true })
        .then(() => binding.idle())
        .then(settled, settled);
    const node = useGraphStore.getState().nodes.get(into.card);
    if (node) announce(`${nodeName(node)} is in the cable`);
    return true;
}

/** Where it covers one of the two it stands between now, or leaves no cable to be seen, they make room. */
function standBetween({ card, wire }: IntoCable): void {
    const content = cardOf(card)?.closest<HTMLElement>('.node-canvas-content');
    const cards = content ? cardsDrawn(content) : new Map();
    const its = cards.get(card);
    cards.delete(card);
    const tight = [wire.sourceNodeId, wire.targetNodeId].some((id) => {
        const other = cards.get(id);
        return other && its && its.x < other.x + other.width + SEEN && other.x < its.x + its.width + SEEN && its.y < other.y + other.height && other.y < its.y + its.height;
    });
    const room = its && tight ? roomOnCable(cards, wire.sourceNodeId, wire.targetNodeId, its) : null;
    if (!room) return;
    const { nodes, moveNodes } = useGraphStore.getState();
    moveNodes(new Map([...room.moved, [card, room.at] as const].filter(([id]) => nodes.has(id))));
}
