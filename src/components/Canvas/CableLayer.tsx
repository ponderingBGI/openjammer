import { useLayoutEffect, useRef, type MouseEventHandler, type ReactNode } from 'react';
import { useCanvasStore } from '../../store/canvasStore';
import { paintedNow } from './farness';
import { attachLive, lookAgain } from './liveCables';

/** The canvas for those that move (`liveCables.ts`), under the one drawing all cables of a level lie in, painted as large as it is seen. Its cables are not drawn again when that changes. */
export function CableLayer({ onMouseMove, children }: { onMouseMove: MouseEventHandler<SVGSVGElement>; children: ReactNode }) {
    const painted = useCanvasStore(paintedNow);
    const live = useRef<HTMLCanvasElement>(null);
    useLayoutEffect(() => attachLive(live.current!), []);
    // The canvas of cards was drawn again: one of them may be held or parted now.
    useLayoutEffect(lookAgain);
    return <>
        <canvas ref={live} className="connections-live" aria-hidden="true" hidden />
        <div className="connections-layer" style={{ transform: `scale(${1 / painted})` }}>
            <svg onMouseMove={onMouseMove}><g transform={`scale(${painted})`}>{children}</g></svg>
        </div>
    </>;
}
