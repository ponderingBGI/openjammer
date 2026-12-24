/** From one sound to the next: an instrument plays another in its place, asked for by name or with a pad. */

import type { GraphNode } from '../engine/types';
import { useGraphStore } from '../store/graphStore';
import { otherSound } from './coreInstruments';
import { playInstrument } from './names';
import { CORE_KIND_KEY } from './nodeKeys';
import { OLDER_KINDS, recordedOf, type Choice } from './recorded';
import { tryOut } from './tryOut';

export interface NextSound {
    node: GraphNode;
    choice: Choice;
}

/** What `id` would play next, if it is one of the instruments that are turned through. */
export function nextSound(id: string | undefined, by: 1 | -1, alike = false): NextSound | undefined {
    const node = id === undefined ? undefined : useGraphStore.getState().nodes.get(id);
    const { [CORE_KIND_KEY]: kind, family = 0 } = (node?.data ?? {}) as { [CORE_KIND_KEY]?: string; family?: number };
    if (!node || !kind || !(recordedOf(kind) || OLDER_KINDS.has(kind))) return undefined;
    return { node, choice: otherSound(kind, family, by, alike) };
}

/** Play it. `quietly`: without a note to hear it by, which a room would hear too. */
export async function goToSound(next: NextSound | undefined, quietly = false): Promise<void> {
    if (!next) return;
    await playInstrument(next.node.id, next.choice);
    if (!quietly) tryOut(next.node.id, next.choice);
}
