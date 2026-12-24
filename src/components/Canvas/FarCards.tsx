/**
 * The cards of a level seen from far away: each is a still tile, with the
 * picture of what it is, the colour of its lane and its name. The cards
 * themselves are not drawn, but they are there: what is pressed is the card.
 */

import { memo, useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { useCoreRuntime } from '../../core/coreRuntime';
import { nodeName } from '../../engine/registry';
import type { GraphNode } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { cardTint, useCardLane } from '../Arrangement/cardLanes';
import { KindToy } from '../Nodes/drawn/KindToy';
import { paintedAt } from './farness';
import { namesWithRoom, type FarCard } from './farNames';
import type { CardBox } from '../../utils/spawnPlacement';
import './FarCards.css';

/** The sizes of the names change in steps of this many to a doubling. */
const FINE = 4;

const Tile = memo(function Tile({ node, x, y, width, height, named, pointed }: { node: GraphNode; x: number; y: number; width: number; height: number; named: boolean; pointed: boolean }) {
    const kind = useCoreRuntime((state) => state.binding?.session.kinds.get(String((node.data as Record<string, unknown>)[CORE_KIND_KEY])));
    const chosen = useGraphStore((state) => state.selectedNodeIds.has(node.id));
    const lane = useCardLane(node.id);
    return (
        <span
            className={['far-card', chosen && 'is-chosen', pointed && 'is-pointed'].filter(Boolean).join(' ')}
            style={{ left: x, top: y, width, height, ...(lane.tint ? { '--track-tint': lane.tint } : {}) } as React.CSSProperties}
        >
            <KindToy kind={kind} lively={pointed} />
            {(named || pointed || chosen) && <span className="far-card__name">{nodeName(node)}</span>}
        </span>
    );
});

/** `boxes` says where each card is seen, which is not where it was put when it stepped aside; it is another function when one is elsewhere. */
export function FarCards({ nodes, boxes }: { nodes: ReadonlyMap<string, GraphNode>; boxes: () => ReadonlyMap<string, CardBox> }) {
    const step = useCanvasStore((state) => Math.floor(Math.log2(state.zoom) * FINE));
    const zoom = 2 ** (step / FINE);
    const painted = useCanvasStore((state) => paintedAt(state.zoom));
    const seen = useMemo(() => boxes(), [boxes]);
    // Those that are seen as they are, from any distance: known once they are there.
    const all = [...nodes.keys()].join(' ');
    const [asDrawn, setAsDrawn] = useState<ReadonlySet<string> | null>(null);
    useLayoutEffect(() => {
        setAsDrawn(new Set([...document.querySelectorAll<HTMLElement>('[data-canvas-node-root][data-as-drawn]')].map((root) => root.dataset.canvasNodeRoot!)));
    }, [all]);
    const named = useMemo(() => namesWithRoom([...nodes.values()].flatMap((node): FarCard[] => {
        const box = seen.get(node.id);
        return box ? [{ id: node.id, name: nodeName(node), ...box, weight: cardTint(node.id) ? 1 : 0 }] : [];
    }), zoom), [nodes, seen, zoom]);

    const [pointed, setPointed] = useState<string | null>(null);
    useEffect(() => {
        const over = (event: PointerEvent) => setPointed((event.target as Element).closest?.<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot ?? null);
        window.addEventListener('pointerover', over);
        return () => window.removeEventListener('pointerover', over);
    }, []);

    return (
        <div className="far-cards" style={{ transform: `scale(${1 / painted})` }} aria-hidden="true"><div style={{ transform: `scale(${painted})`, '--away': 1 / zoom } as React.CSSProperties}>
            {[...nodes.values()].map((node) => {
                const box = seen.get(node.id);
                return box && asDrawn && !asDrawn.has(node.id) && <Tile key={node.id} node={node} {...box} named={named.has(node.id)} pointed={pointed === node.id} />;
            })}
        </div></div>
    );
}
