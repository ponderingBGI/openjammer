/** Whether an effect is on, and turning several at once (`EffectSwitch.tsx`). */

import type { GraphNode } from '../../engine/types';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CORE_DRIVEN_KEY, CORE_KIND_KEY } from '../../core/nodeKeys';
import { SWITCH } from '../../core/passes';
import { useGraphStore } from '../../store/graphStore';

type Data = Record<string, unknown>;

/** Whether the patch has it on: it is, until it is said otherwise. */
export const isOn = (node: GraphNode) => Number((node.data as Data)[SWITCH] ?? 1) >= 0.5;

/** All the effects among `ids` off, or, when all of them are off, on again, as one step to undo. False when none of them is one. */
export function switchEffects(ids: Iterable<string>): boolean {
    const kinds = useCoreRuntime.getState().binding?.session.kinds;
    const { nodes, updateNodeData, beginGesture, endGesture } = useGraphStore.getState();
    const effects = [...ids].flatMap((id) => {
        const node = nodes.get(id);
        const data = node?.data as Data | undefined;
        return node && kinds?.get(String(data?.[CORE_KIND_KEY]))?.switched && !(data?.[CORE_DRIVEN_KEY] as Data | undefined)?.[SWITCH] ? [node] : [];
    });
    if (!effects.length) return false;
    const on = effects.every((node) => !isOn(node)) ? 1 : 0;
    beginGesture();
    for (const { id } of effects) updateNodeData(id, { [SWITCH]: on });
    endGesture();
    return true;
}
