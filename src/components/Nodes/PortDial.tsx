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

import type { MouseEvent, PointerEvent, ReactNode } from 'react';
import type { Swing } from '@openjammer/oj-ui';
import { splitStoreId } from '../../core/coreGroups';
import { swayOf } from '../../core/nodeKeys';
import { swayed, swingOf } from '../../core/sway';
import { useCoreValue } from '../../core/useCoreValue';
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
}

export interface PortDialProps {
    node: string;
    /** The input the dial sets, by its name in the engine. */
    port: string;
    /** The output that drives the input, where one does. */
    from: string | undefined;
    /** What the input holds of its own. */
    value: number;
    /** `turn` turns what drives it instead: the control of a device, or the song. */
    children: (dial: Dialled, turn: ((value: number) => void) | null) => ReactNode;
}

/** How far something moves the dial of `port` around `value`, and what sets it. */
function useSwing(node: string, port: string, value: number): Swing | undefined {
    const sway = useGraphStore((state) => swayOf(state.nodes.get(node)?.data, port));
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const gesture = useGestureBracket();
    const { holder } = splitStoreId(node);
    const id = sway && (holder === null ? sway.node : `${holder}/${sway.node}`);
    const by = Number(useCoreValue(id ? `${id}.move` : null) ?? NaN);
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

export function PortDial({ node, port, from, value, children }: PortDialProps) {
    const socket = useSocket(port);
    const { turn, ...dialled } = useDialled(node, port, from, value);
    const swing = useSwing(node, port, dialled.value);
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
        {children({ ...dialled, socket, swing }, turn)}
    </span>;
}
