/**
 * U23 — Presence overlay: live peer cursors + selection rings.
 *
 * A clean, self-contained overlay that renders OTHER peers' live cursors and
 * their selected-node highlights on top of the node canvas. It deliberately
 * does NOT restructure the canvas — it is a sibling layer that reads peer
 * presence from {@link useCollabStore} and the live graph from the graph store.
 *
 * Coordinates: peer cursors are stored in CANVAS coordinates, so this layer is
 * placed INSIDE the canvas's transformed content (translate+scale), letting
 * cursors line up regardless of pan/zoom. It also filters peers to the canvas
 * level the local user is currently viewing.
 *
 * On the core the peers are the people of the other pages connected to the
 * same engine (`core/corePresence.ts`); otherwise those of the Loro session.
 *
 * If there is no active session this renders nothing — zero impact on the
 * single-user experience.
 */

import type { CSSProperties } from 'react';
import type { Position } from '../../engine/types';
import { useCollabStore } from '../../store/collabStore';
import { useCorePresence } from '../../core/corePresenceStore';
import { useGraphStore, getNodeDimensions } from '../../store/graphStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import './PresenceOverlay.css';

export function PresenceOverlay() {
    const oldStatus = useCollabStore((s) => s.status);
    const oldPeers = useCollabStore((s) => s.peers);
    const coreActive = useCorePresence((s) => s.active);
    const corePeers = useCorePresence((s) => s.peers);
    const status = coreActive ? 'connected' : oldStatus;
    const peers = coreActive ? corePeers : oldPeers;
    const currentViewNodeId = useCanvasNavigationStore((s) => s.currentViewNodeId);
    const nodes = useGraphStore((s) => s.nodes);

    if (status !== 'connected' || peers.length === 0) return null;

    // Only show peers viewing the SAME canvas level as us.
    const visiblePeers = peers.filter((p) => (p.viewNodeId ?? null) === (currentViewNodeId ?? null));

    return (
        <div className="presence-overlay" aria-hidden>
            {/* Selection rings around nodes other peers have selected. */}
            {visiblePeers.flatMap((peer) =>
                peer.selection
                    .filter((nodeId) => nodes.has(nodeId))
                    .map((nodeId, index) => {
                        const node = nodes.get(nodeId)!;
                        const dims = renderedSize(nodeId) ?? getNodeDimensions(node);
                        // Their name once, on the first thing they chose, unless their pointer is on it already.
                        const named = index === 0 && !pointsAt(peer.cursor, node.position, dims);
                        return (
                            <div
                                key={`${peer.peerId}-sel-${nodeId}`}
                                className="presence-selection"
                                style={{
                                    left: node.position.x,
                                    top: node.position.y,
                                    width: dims.width,
                                    height: dims.height,
                                    // The peer's colour is data; the ring geometry
                                    // is CSS. One 1.5px dashed edge, no halo.
                                    borderColor: peer.color,
                                    '--peer-color': peer.color,
                                } as CSSProperties}
                            >
                                {/* Whose choice it is, when their pointer is elsewhere. */}
                                {named && <span className="presence-name presence-selection-label">{label(peer)}</span>}
                            </div>
                        );
                    }),
            )}

            {/* Live cursors. */}
            {visiblePeers.map((peer) =>
                peer.cursor ? (
                    <div
                        key={`${peer.peerId}-cursor`}
                        className="presence-cursor"
                        style={{ left: peer.cursor.x, top: peer.cursor.y }}
                    >
                        {/* The arrow is filled with the peer's own colour and
                            outlined with the canvas surface token, so it stays
                            legible over a node or over the dot grid in either
                            theme. The outline is CSS, never a literal white. */}
                        <svg width="18" height="18" viewBox="0 0 18 18" fill="none">
                            <path
                                d="M2 2 L2 14 L5.5 10.5 L8 16 L10 15 L7.5 9.5 L13 9.5 Z"
                                fill={peer.color}
                                strokeWidth="1"
                            />
                        </svg>
                        {/* The label is the peer's name pill: a faint tint of
                            their colour over the surface, edged in the full
                            colour. Text stays a token, so it is legible
                            whatever colour they picked. */}
                        <span className="presence-name presence-cursor-label" style={{ '--peer-color': peer.color } as CSSProperties}>
                            {label(peer)}
                        </span>
                    </div>
                ) : null,
            )}
        </div>
    );
}

/** A person's name, and that they are on another computer when they are. */
function label(peer: { name: string; remote?: boolean }): string {
    return peer.remote ? `${peer.name} · remote` : peer.name;
}

/**
 * The size a node's card is drawn at, in canvas units (the overlay sits inside
 * the same transform), so an outline hugs the card; null before it is drawn.
 */
function renderedSize(nodeId: string): { width: number; height: number } | null {
    if (typeof document === 'undefined') return null;
    const card = document.querySelector(`[data-canvas-node-root="${CSS.escape(nodeId)}"]`);
    return card instanceof HTMLElement && card.offsetWidth > 0 ? { width: card.offsetWidth, height: card.offsetHeight } : null;
}

/** Whether a pointer is on a card, or just beside it. */
function pointsAt(cursor: Position | null, at: Position, size: { width: number; height: number }): boolean {
    const near = 48;
    return cursor !== null && cursor.x >= at.x - near && cursor.x <= at.x + size.width + near && cursor.y >= at.y - near && cursor.y <= at.y + size.height + near;
}
