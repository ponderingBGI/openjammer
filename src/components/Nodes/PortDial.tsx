/**
 * What every dial of an input has in common, on whichever face it is.
 *
 * - Its socket is at the dial (`sockets.ts`).
 * - A cable turns it: the dial moves with what the cable brings, and no hand can.
 * - A device's control turns it: hold the dial and move the control, and it
 *   does from now on. Then the dial moves with the hand on the device, and
 *   turning it here turns the same thing.
 */

import type { PointerEvent, ReactNode } from 'react';
import { turnedBy } from '../../core/coreDevices';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreValue } from '../../core/useCoreValue';
import { holdDial } from '../../midi/deviceStore';
import { useSocket } from './sockets';

/** What a dial or a row shows of its input, spread on a `Knob` or a `ParamRow`. */
export interface Dialled {
    value: number;
    /** A cable turns it, not a hand. */
    driven: boolean;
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
    /** `turn` turns the control of the device that drives it, where one does. */
    children: (dial: Dialled, turn: ((value: number) => void) | null) => ReactNode;
}

export function PortDial({ node, port, from, value, children }: PortDialProps) {
    const socket = useSocket(port);
    const binding = useCoreRuntime((state) => state.binding);
    const by = binding && from ? turnedBy(binding, node, from) : null;
    const given = Number(useCoreValue(by?.from ?? from ?? null) ?? NaN);
    const hold = (event: PointerEvent) => {
        if (!(event.target as Element).closest('[data-port-id]')) holdDial(node, port);
    };
    return <span style={{ display: 'contents' }} onPointerDownCapture={hold}>
        {children({ value: Number.isFinite(given) ? given : value, driven: Boolean(from) && !by, socket }, by?.turn ?? null)}
    </span>;
}
