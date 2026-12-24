/**
 * What every dial of an input has in common, on whichever face it is.
 *
 * - Its socket is at the dial (`sockets.ts`).
 * - A cable turns it: the dial moves with what the cable brings, and no hand can.
 * - A device's control turns it: hold the dial and move the control, and it
 *   does from now on. Then the dial moves with the hand on the device, and
 *   turning it here turns the same thing.
 * - The song turns it: the dial moves with the song, and a hand on it, or on the
 *   device's control, goes into the song.
 */

import type { PointerEvent, ReactNode } from 'react';
import { holdDial } from '../../midi/deviceStore';
import { useSocket } from './sockets';
import { useDialled, type Held } from './useDialled';

/** What a dial or a row shows of its input, spread on a `Knob` or a `ParamRow`. */
export interface Dialled extends Held {
    socket: ReactNode;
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

export function PortDial({ node, port, from, value, children }: PortDialProps) {
    const socket = useSocket(port);
    const { turn, ...dialled } = useDialled(node, port, from, value);
    const hold = (event: PointerEvent) => {
        if (!(event.target as Element).closest('[data-port-id]')) holdDial(node, port);
    };
    return <span style={{ display: 'contents' }} onPointerDownCapture={hold}>
        {children({ ...dialled, socket }, turn)}
    </span>;
}
