import { useMemo } from 'react';
import type { GraphNode } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import { getNodeDimensions } from '../../store/graphStore';
import { showAll } from './showWhole';

/** Cards that take less than this of the screen, all of them together, are as good as lost. */
const SPECK = 20;

/** Shown while no card of the level is in sight: it points to where they are, and takes you there. */
export function WayBack({ nodes }: { nodes: ReadonlyMap<string, GraphNode> }) {
    const box = useMemo(() => {
        const all = [...nodes.values()].map((node) => ({ ...node.position, ...getNodeDimensions(node) }));
        return {
            left: Math.min(...all.map(({ x }) => x)),
            top: Math.min(...all.map(({ y }) => y)),
            right: Math.max(...all.map(({ x, width }) => x + width)),
            bottom: Math.max(...all.map(({ y, height }) => y + height)),
        };
    }, [nodes]);
    // In degrees, or null: drawn again only when that changes, not with every move of the canvas.
    const direction = useCanvasStore(({ pan, zoom, canvasRect: { width, height } }) => {
        const [left, right] = [box.left * zoom + pan.x, box.right * zoom + pan.x];
        const [top, bottom] = [box.top * zoom + pan.y, box.bottom * zoom + pan.y];
        const inSight = right >= 0 && left <= width && bottom >= 0 && top <= height;
        if (inSight && Math.max(right - left, bottom - top) >= SPECK) return null;
        return Math.round(Math.atan2((top + bottom - height) / 2, (left + right - width) / 2) * (180 / Math.PI));
    });
    if (direction === null) return null;
    return (
        <button className="back-to-action" onClick={showAll} style={{ '--arrow-rotation': `${direction}deg` } as React.CSSProperties}>
            <span className="back-to-action-arrow">→</span>
            <span className="back-to-action-label">Back to nodes</span>
        </button>
    );
}
