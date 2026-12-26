/**
 * What every dial of an input has in common, on whichever face it is.
 *
 * - Its socket is at the dial (`sockets.ts`), and a cable can be let go on the dial itself.
 * - A cable turns it: the dial moves with what the cable brings, and no hand can.
 * - A device's control turns it: hold the dial and move the control, and it
 *   does from now on. Then the dial moves with the hand on the device, and
 *   turning it here turns the same thing.
 * - The song turns it: the dial moves with the song, and a hand on it, or on the
 *   device's control, goes into the song.
 * - Something moves it around where the hand has it (`ctl.sway`): a slow wave, the
 *   kick. It is still the hand's, and how far it is moved is pulled at the dial.
 */

import { useContext, useMemo, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { useFoldShut, type Swing } from '@openjammer/oj-ui';
import { heldBy, turnedBy } from '../../core/coreDevices';
import { splitStoreId } from '../../core/coreGroups';
import { useCoreRuntime } from '../../core/coreRuntime';
import { hearSeen, SightContext } from '../../core/inSight';
import { isMoving, swayOf } from '../../core/nodeKeys';
import { swayed, swingOf } from '../../core/sway';
import { useSeenValue } from '../../core/useCoreValue';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { useGestureBracket } from './nodeControls';
import { holdDial } from '../../midi/deviceStore';
import { dialUnder } from './landing';
import { useSocket } from './sockets';
import { useDialled, type Held } from './useDialled';

/** What a dial or a row shows of its input, spread on a `Knob` or a `ParamRow`. */
export interface Dialled extends Held {
    socket: ReactNode;
    swing?: Swing;
    live?: (hear: (value: number) => void) => () => void;
}

export interface PortDialProps {
    node: string;
    /** The input the dial sets, by its name in the engine. */
    port: string;
    /** The output that drives the input, where one does. */
    from: string | undefined;
    /** What the input holds of its own. */
    value: number;
    /** True when the rendered control supports `dial.live` for zero-React driven updates. */
    imperative?: boolean;
    /** `turn` turns what drives it instead: the control of a device, or the song. */
    children: (dial: Dialled, turn: ((value: number) => void) | null) => ReactNode;
}

/** How far something moves the dial of `port` around `value`, and what sets it. */
function useSwing(node: string, port: string, value: number, shut: boolean): Swing | undefined {
    const sway = useGraphStore((state) => swayOf(state.nodes.get(node)?.data, port));
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const gesture = useGestureBracket();
    const { holder } = splitStoreId(node);
    const id = sway && (holder === null ? sway.node : `${holder}/${sway.node}`);
    const by = Number(useSeenValue(id ? `${id}.move` : null, shut) ?? NaN);
    if (!sway || !id) return undefined;
    return {
        ends: swingOf(sway, value),
        now: Number.isFinite(by) ? swayed(sway, value, by) : undefined,
        depth: sway.depth,
        reach: 1 - sway.rest,
        onDepth: (depth) => {
            gesture.begin();
            updateNodeData(id, { depth });
        },
        onDone: gesture.end,
    };
}

export function PortDial({ node, port, from, value, imperative = false, children }: PortDialProps) {
    const shut = useFoldShut();
    const socket = useSocket(port);
    const hub = useCoreRuntime((state) => state.hub);
    const binding = useCoreRuntime((state) => state.binding);
    const sight = useContext(SightContext);
    const moving = useGraphStore((state) => Boolean(isMoving(swayOf(state.nodes.get(node)?.data, port), from)));
    const wired = moving ? undefined : from;
    const by = binding && wired ? turnedBy(binding, node, wired) : null;
    const held = binding && wired ? heldBy(binding, node, wired) : null;
    // Purely cable-driven knobs update directly through DOM refs without React renders.
    const liveRef = imperative && !shut && hub && wired && !by && !held ? wired : null;
    const { turn, ...dialled } = useDialled(node, port, from, value, shut || liveRef !== null);
    const live = useMemo(() => {
        if (!liveRef || !hub) return undefined;
        return (hear: (next: number) => void) => hearSeen(hub, sight, liveRef, (said) => {
            const parsed = Number(said ?? NaN);
            if (Number.isFinite(parsed)) hear(parsed);
        });
    }, [hub, sight, liveRef]);
    const swing = useSwing(node, port, dialled.value, shut);
    const hold = (event: PointerEvent) => {
        if ((event.target as Element).closest('[data-port-id]')) return;
        if (holdDial(node, port, event.currentTarget as Element)) event.stopPropagation();
    };
    /** A cable over the dial is over its socket, where it fits, and off it over the card again. */
    const aim = (event: MouseEvent, on: boolean) => {
        const { isConnecting, setHoverTarget } = useCanvasStore.getState();
        const card = isConnecting && useGraphStore.getState().nodes.get(node);
        if (!card || (event.target as Element).closest('[data-port-id]')) return;
        setHoverTarget(node, on ? dialUnder(card, event.target as Element) : undefined);
    };
    return <span style={{ display: 'contents' }} data-dial={port} onPointerDownCapture={hold} onMouseOver={(event) => aim(event, true)} onMouseLeave={(event) => aim(event, false)}>
        {children({ ...dialled, socket, swing, live }, turn)}
    </span>;
}
