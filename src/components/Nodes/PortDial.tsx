/**
 * What every dial of an input has in common with the hardware on the table.
 *
 * Hold the dial and move a control of a device: that control turns it from now
 * on. Then the dial moves with the hand on the device, and turning it here
 * turns the same thing. A dial that anything else drives stays as it is: `turn`
 * is null and it shows what it was given.
 */

import type { ReactNode } from 'react';
import { turnedBy } from '../../core/coreDevices';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreValue } from '../../core/useCoreValue';
import { holdDial } from '../../midi/deviceStore';

export interface PortDialProps {
    node: string;
    /** The input the dial sets, by its name in the engine. */
    port: string;
    /** The output that drives the input, where one does. */
    from: string | undefined;
    value: number;
    children: (value: number, turn: ((value: number) => void) | null) => ReactNode;
}

export function PortDial({ node, port, from, value, children }: PortDialProps) {
    const binding = useCoreRuntime((state) => state.binding);
    const by = binding && from ? turnedBy(binding, node, from) : null;
    const given = useCoreValue(by?.from ?? null);
    const now = given === undefined || !Number.isFinite(Number(given)) ? value : Number(given);
    return <span style={{ display: 'contents' }} onPointerDownCapture={() => holdDial(node, port)}>{children(by ? now : value, by?.turn ?? null)}</span>;
}
