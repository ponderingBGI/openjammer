import type { MouseEventHandler, ReactNode } from 'react';
import { useCanvasStore } from '../../store/canvasStore';
import { paintedAt } from './farness';

/** The one drawing all cables of a level lie in, painted as large as it is seen. Its cables are not drawn again when that changes. */
export function CableLayer({ onMouseMove, children }: { onMouseMove: MouseEventHandler<SVGSVGElement>; children: ReactNode }) {
    const painted = useCanvasStore((state) => paintedAt(state.zoom));
    return (
        <div className="connections-layer" style={{ transform: `scale(${1 / painted})` }}>
            <svg onMouseMove={onMouseMove}><g transform={`scale(${painted})`}>{children}</g></svg>
        </div>
    );
}
