/**
 * Who else is on the patch: a person's name, colour, pointer, level and
 * selection, as the presence pills and pointers draw them (`corePresence.ts`,
 * the remote link). Moved from the old collaboration types (`collab/types.ts`).
 */

import type { Position } from '../engine/types';

/** The colours a person is given on the canvas, as the tint of their name pill and their pointer. */
export const PEER_COLORS: readonly string[] = [
    '#ef4444', '#f97316', '#eab308', '#22c55e',
    '#06b6d4', '#3b82f6', '#8b5cf6', '#ec4899',
];

/** Live presence for a single peer. */
export interface PeerPresence {
    /** Stable per-tab peer id. */
    peerId: string;
    /** Display name (user-chosen, defaults to "Peer N"). */
    name: string;
    /** Color used to tint this peer's cursor/selection in the UI. */
    color: string;
    /** Live cursor position in CANVAS coordinates (null if unknown). */
    cursor: Position | null;
    /** The canvas level (parent node id, or null for root) the peer is viewing. */
    viewNodeId: string | null;
    /** Node ids the peer currently has selected. */
    selection: string[];
    /** Epoch ms of the last presence update (used for stale eviction). */
    lastSeen: number;
    /** On the core: a person on another computer, whose page is linked to this engine's patch. */
    remote?: boolean;
}
