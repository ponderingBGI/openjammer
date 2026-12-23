/** Which device a node's card draws. */

import { CORE_KIND_KEY } from '../../core/nodeKeys';
import type { GraphNode } from '../../engine/types';
import { useFace } from '../../midi/deviceStore';
import type { Face } from '../../midi/learn';

/** The name a `midi.in` hears its device by, or `''`. */
export const heardName = (node: GraphNode) => {
    const data = node.data as Record<string, unknown>;
    return data[CORE_KIND_KEY] === 'midi.in' && typeof data.name === 'string' ? data.name : '';
};

/** The device a node hears, as its card draws it, or null for a node that hears none or any. */
export const useDeviceFace = (node: GraphNode): Face | null => useFace(heardName(node));
