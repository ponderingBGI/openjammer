/** Which device a node's card draws, and what to call its controls. */

import { useMemo } from 'react';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import type { GraphNode } from '../../engine/types';
import type { Control, ControlType } from '../../midi/devices';
import { faceFor, useDevices } from '../../midi/deviceStore';
import type { Face } from '../../midi/learn';

const WORDS: Readonly<Record<ControlType, string>> = { knob: 'Knob', fader: 'Fader', pad: 'Pad', button: 'Button', wheel: 'Wheel', keys: 'Keys' };

/** What to call a control: its number on the device says little alone, its own name says it all. */
export function controlName([type, label]: Control): string {
    return /^\w?\d*$/.test(label) ? `${WORDS[type]} ${label}`.trim() : label;
}

/** The name a `midi.in` hears its device by, or `''`. */
export const heardName = (node: GraphNode) => {
    const data = node.data as Record<string, unknown>;
    return data[CORE_KIND_KEY] === 'midi.in' && typeof data.name === 'string' ? data.name : '';
};

/** The device a node hears, as its card draws it, or null for a node that hears none or any. */
export function useDeviceFace(node: GraphNode): Face | null {
    const name = heardName(node);
    const library = useDevices((state) => state.library);
    const learned = useDevices((state) => state.learned);
    return useMemo(() => faceFor({ library, learned }, name), [library, learned, name]);
}
