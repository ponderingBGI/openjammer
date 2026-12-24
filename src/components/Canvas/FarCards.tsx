/**
 * The cards of a level seen from far away: each is a still tile, with the
 * picture of what it is, the colour of its lane and its name. The cards
 * themselves are not drawn, but they are there: what is pressed is the card.
 */

import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CORE_KIND_KEY } from '../../core/nodeKeys';
import { useCoreRuntime } from '../../core/coreRuntime';
import { nodeName } from '../../engine/registry';
import type { GraphNode } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { cardTint, useCardLane } from '../Arrangement/cardLanes';
import { KindToy } from '../Nodes/drawn/KindToy';
import { paintedNow } from './farness';
import { cableSides, namesWithRoom, type FarCard, type NameAt } from './farNames';
import { drawnSizes } from './levelBounds';
import { holdTile } from './stepAside';
import { showTiles } from './turnCards';
import './FarCards.css';

/** Where a sound begins: a chain of cards is found by the first of them. */
const MADE_THERE: ReadonlySet<string> = new Set(['instruments', 'input']);
/** The sizes of the names change in steps of this many to a doubling. */
const FINE = 4;

const Tile = memo(function Tile({ node, width, height, named, pointed }: { node: GraphNode; width: number; height: number; named: NameAt | undefined; pointed: boolean }) {
    const kind = useCoreRuntime((state) => state.binding?.session.kinds.get(String((node.data as Record<string, unknown>)[CORE_KIND_KEY])));
    const chosen = useGraphStore((state) => state.selectedNodeIds.has(node.id));
    const lane = useCardLane(node.id);
    const { id } = node;
    const tile = useRef<HTMLSpanElement>(null);
    useLayoutEffect(() => holdTile(id, tile.current!), [id]);
    return (
        <span
            ref={tile}
            className={['far-card', chosen && 'is-chosen', pointed && 'is-pointed'].filter(Boolean).join(' ')}
            style={{ left: node.position.x, top: node.position.y, width, height, ...(lane.tint ? { '--track-tint': lane.tint } : {}) } as React.CSSProperties}
        >
            <KindToy kind={kind} lively={pointed} />
            {(named || pointed || chosen) && <span className="far-card__name" data-at={named ?? 'above'}>{nodeName(node)}</span>}
        </span>
    );
});

export function FarCards({ nodes }: { nodes: ReadonlyMap<string, GraphNode> }) {
    // In flight the names are gone, and come at the size they have at its far end.
    const step = useCanvasStore((state) => Math.floor(Math.log2(state.flight?.far ?? state.zoom) * FINE));
    const zoom = 2 ** (step / FINE);
    const painted = useCanvasStore(paintedNow);
    // A card keeps its size while it is a tile, so they are measured when one comes or goes, once it is there.
    const all = [...nodes.keys()].join(' ');
    const [sizes, setSizes] = useState<ReadonlyMap<string, { width: number; height: number; asDrawn: boolean }>>(new Map());
    useLayoutEffect(() => {
        const sizeOf = drawnSizes();
        const { nodes: drawn } = useGraphStore.getState();
        const asDrawn = new Set([...document.querySelectorAll<HTMLElement>('[data-canvas-node-root][data-as-drawn]')].map((root) => root.dataset.canvasNodeRoot));
        setSizes(new Map(all.split(' ').flatMap((id) => { const node = drawn.get(id); return node ? [[id, { ...sizeOf(node), asDrawn: asDrawn.has(id) }] as const] : []; })));
    }, [all]);
    useLayoutEffect(showTiles, [sizes]);
    const connections = useGraphStore((state) => state.connections);
    const cables = useMemo(() => cableSides(connections.values()), [connections]);
    const named = useMemo(() => namesWithRoom([...nodes.values()].flatMap((node): FarCard[] => {
        const size = sizes.get(node.id);
        return size ? [{ id: node.id, name: nodeName(node), ...node.position, ...size, weight: cardTint(node.id) ? 2 : MADE_THERE.has(node.category) ? 1 : 0, cables: cables.get(node.id) }] : [];
    }), zoom), [nodes, sizes, zoom, cables]);

    const [pointed, setPointed] = useState<string | null>(null);
    useEffect(() => {
        const over = (event: PointerEvent) => setPointed((event.target as Element).closest?.<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot ?? null);
        window.addEventListener('pointerover', over);
        return () => window.removeEventListener('pointerover', over);
    }, []);

    return (
        <div className="far-cards" style={{ transform: `scale(${1 / painted})` }} aria-hidden="true"><div style={{ transform: `scale(${painted})`, '--away': 1 / zoom } as React.CSSProperties}>
            {[...nodes.values()].map((node) => {
                const size = sizes.get(node.id);
                return size && !size.asDrawn && <Tile key={node.id} node={node} width={size.width} height={size.height} named={named.get(node.id)} pointed={pointed === node.id} />;
            })}
        </div></div>
    );
}
