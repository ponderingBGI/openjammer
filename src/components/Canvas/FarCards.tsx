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
import { cableSides, namesWithRoom, type FarCard, type NameAt } from './farNames';
import { paintedNow } from './farness';
import { holdTile } from './stepAside';
import { showTiles } from './turnCards';
import type { CardBox } from '../../utils/spawnPlacement';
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

/** `boxes` says where each card is seen, which is not where it was put when it stepped aside; it is another function when one is elsewhere. */
export function FarCards({ nodes, boxes }: { nodes: ReadonlyMap<string, GraphNode>; boxes: () => ReadonlyMap<string, CardBox> }) {
    // In flight the names are gone, and come at the size they have at its far end.
    const step = useCanvasStore((state) => Math.floor(Math.log2(state.flight?.far ?? state.zoom) * FINE));
    const zoom = 2 ** (step / FINE);
    const painted = useCanvasStore(paintedNow);
    const seen = useMemo(() => boxes(), [boxes]);
    // Those that are seen as they are, from any distance: known once they are there.
    const all = [...nodes.keys()].join(' ');
    const [asDrawn, setAsDrawn] = useState<ReadonlySet<string> | null>(null);
    useLayoutEffect(() => {
        setAsDrawn(new Set([...document.querySelectorAll<HTMLElement>('[data-canvas-node-root][data-as-drawn]')].map((root) => root.dataset.canvasNodeRoot!)));
    }, [all]);
    useLayoutEffect(showTiles, [asDrawn, seen]);
    const connections = useGraphStore((state) => state.connections);
    const cables = useMemo(() => cableSides(connections.values()), [connections]);
    const named = useMemo(() => namesWithRoom([...nodes.values()].flatMap((node): FarCard[] => {
        const box = seen.get(node.id);
        return box ? [{ id: node.id, name: nodeName(node), ...box, weight: cardTint(node.id) ? 2 : MADE_THERE.has(node.category) ? 1 : 0, cables: cables.get(node.id) }] : [];
    }), zoom), [nodes, seen, zoom, cables]);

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
                return box && asDrawn && !asDrawn.has(node.id) && <Tile key={node.id} node={node} width={box.width} height={box.height} named={named.get(node.id)} pointed={pointed === node.id} />;
            })}
        </div></div>
    );
}
