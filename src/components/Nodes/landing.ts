/**
 * Where a cable in the hand goes on a card. Shown while it is over the card
 * and asked again when it is let go, by the pointer and by the keyboard, so
 * what is seen is what happens.
 *
 * Let go on a socket that takes it, or on a dial that speaks what it carries,
 * it goes there. Anywhere else on the card
 * it goes into the socket that fits what it carries (`fitIn`, `fitOut` in
 * `core/cables.ts`).
 */

import type { Connection, GraphNode, PortDefinition } from '../../engine/types';
import { carries, fitIn, fitOut, speaks, takes } from '../../core/cables';
import { isPluginParam, PLUGIN_OWN, pluginFaceParams, useCorePlugins } from '../../core/corePlugins';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CORE_DRIVEN_KEY, CORE_KIND_KEY, corePortName } from '../../core/nodeKeys';
import type { Kind, KindPort } from '../../core/protocol';
import { inputShown } from '../../core/shownInputs';
import { outputShownAtRest } from '../../core/shownOutputs';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';

interface End {
    nodeId: string;
    portId: string;
}

/** The empty slot of a group's panel: a cable that lands in it makes a port. */
export const isEmptyPort = (port: PortDefinition): boolean => port.id.startsWith('empty-') || port.name === '';

const kindOf = (node: GraphNode | undefined): Kind | undefined =>
    useCoreRuntime.getState().binding?.session.kinds.get(String((node?.data as Record<string, unknown> | undefined)?.[CORE_KIND_KEY]));

/** The parameters a plugin has on its face now; null for any other kind. */
export function faceParamsOf(node: GraphNode, kind: Kind | undefined): Set<string> | null {
    if (!kind?.plugin) return null;
    const { pinned, dropped } = useCorePlugins.getState();
    const sets = useCoreRuntime.getState().binding?.session.patch.nodes.get(node.id)?.sets.keys() ?? [];
    return pluginFaceParams(kind, sets, ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>, pinned[node.id], dropped[node.id]);
}

/** What a socket carries, as its kind says it; undefined for an empty slot, which carries anything. */
function carried(node: GraphNode | undefined, port: PortDefinition | undefined): KindPort | undefined {
    if (!node || !port) return undefined;
    // From inside a group its panels are the group's own ports, seen from behind.
    const panel = node.type === 'input-panel' ? 'in' : node.type === 'output-panel' ? 'out' : null;
    const kind = kindOf(panel && node.parentId ? useGraphStore.getState().nodes.get(node.parentId) : node);
    return kind?.[panel ?? (port.direction === 'input' ? 'in' : 'out')].find((one) => one.name === corePortName(port.id));
}

/** One cable in the hand: the output it hangs from, and the input it was pulled out of, or either alone. */
interface Held {
    from?: End;
    to?: End;
    /** The cable that is moved, when it was plugged in. */
    wire?: Connection;
}

const portAt = (end: End | undefined) => {
    const node = end && useGraphStore.getState().nodes.get(end.nodeId);
    return { node, port: node?.ports.find((port) => port.id === end!.portId) };
};
const carriedAt = (end: End | undefined): KindPort | undefined => {
    const { node, port } = portAt(end);
    return carried(node, port);
};

function heldNow(): Held[] {
    const { connectingFrom, pendingDisconnect } = useCanvasStore.getState();
    return (connectingFrom ?? []).map((end, index) => {
        if (portAt(end).port?.direction !== 'input') return { from: end };
        const wire = index === 0 && pendingDisconnect ? useGraphStore.getState().connections.get(pendingDisconnect) : undefined;
        return wire ? { from: { nodeId: wire.sourceNodeId, portId: wire.sourcePortId }, to: end, wire } : { to: end };
    });
}

/** Whether a cable fits a socket of a card: `well` for one that speaks the same, else also one it is turned into something for. */
function fits(held: Held, node: GraphNode, port: PortDefinition, well: boolean): boolean {
    if (port.disabled) return false;
    const far = port.direction === 'input' ? held.from : held.to;
    if (!far || far.nodeId === node.id) return false;
    const [here, there] = [carried(node, port), carriedAt(far)];
    if (!here || !there) return true;
    const [output, input] = port.direction === 'input' ? [there, here] : [here, there];
    return well ? carries(output, input) : takes(output, input);
}

/** Where a cable goes, let go on a card, or on its socket `portId`; null when it goes nowhere there. */
function landOne(held: Held, node: GraphNode, portId: string | undefined, taken: ReadonlySet<string>): string | null {
    const exact = node.ports.find((port) => port.id === portId);
    if (exact && fits(held, node, exact, false)) return exact.id;
    const { from, to, wire } = held;
    // Let go where it was, it goes back in.
    if (wire && !exact && to?.nodeId === node.id) return to.portId;
    if ((from ?? to)!.nodeId === node.id) return null;
    const side = from ? 'input' : 'output';
    const slot = node.ports.find((port) => port.direction === side && isEmptyPort(port));
    if (slot) return slot.id;
    const kind = kindOf(node);
    if (!kind) return null;
    if (!from) {
        const output = fitOut(carriedAt(to), kind, (name) => outputShownAtRest(kind.id, name));
        return node.ports.find((port) => port.direction === 'output' && corePortName(port.id) === output)?.id ?? null;
    }
    const wired = new Set(taken);
    for (const one of useGraphStore.getState().connections.values()) if (one.targetNodeId === node.id && one.id !== wire?.id) wired.add(one.targetPortId);
    const params = faceParamsOf(node, kind);
    const inputs = kind.in.filter((port) => !(params && PLUGIN_OWN.has(port.name)));
    const seen = (port: KindPort) => inputShown(kind.id, port.name, kind) && (!params || !isPluginParam(kind, port) || params.has(port.name));
    return fitIn(carriedAt(from), inputs, (name) => !wired.has(name), seen);
}

/** The dial of a card that `element` is part of, when the cable in the hand speaks what it holds: let go on it, it goes in there. */
export function dialUnder(node: GraphNode, element: Element): string | undefined {
    const dial = element.closest<HTMLElement>('[data-dial]')?.dataset.dial;
    const port = node.ports.find(({ id, direction }) => direction === 'input' && id === dial);
    const [held, another] = heldNow();
    return port && held && !another && fits(held, node, port, true) ? port.id : undefined;
}

/** Where each cable in the hand goes, let go on `node`, or on its socket `portId`. */
export function landings(node: GraphNode, portId?: string): Array<{ held: Held; to: string | null }> {
    const taken = new Set<string>();
    return heldNow().map((held) => {
        const to = landOne(held, node, portId, taken);
        if (to) taken.add(to);
        return { held, to };
    });
}

/** Where a cable pulled from this socket would go, let go on `node`. */
export function landsFrom(end: End, node: GraphNode): string | null {
    return landOne(portAt(end).port?.direction === 'input' ? { to: end } : { from: end }, node, undefined, new Set());
}

/** The sockets of a card that the cable in the hand could go into. */
export interface Fitting {
    /** Those that speak what it carries. */
    well: ReadonlySet<string>;
    /** Those, and the ones it is turned into something for: notes that set a number. */
    all: ReadonlySet<string>;
    /** It has a choice of dials, or only a dial would take it: the card opens under it. */
    opens: boolean;
}

export function fitting(node: GraphNode): Fitting {
    const hand = heldNow();
    const those = (well: boolean) => new Set(node.ports.filter((port) => hand.some((held) => fits(held, node, port, well))).map((port) => port.id));
    const [well, all] = [those(true), those(false)];
    const signal = carriedAt(hand[0]?.from ?? hand[0]?.to);
    return { well, all, opens: Boolean(hand[0]?.from) && all.size > 0 && !(well.size > 0 && signal && speaks(signal)) };
}
