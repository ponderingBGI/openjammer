import type { Position } from '../../engine/types';
import { useCanvasStore } from '../../store/canvasStore';
import { wholeZoom } from './levelBounds';

/** This much smaller than it needs to be to be seen whole: less is still a look at the canvas from afar. */
export const AWAY = 0.4;
/** As far out as a few cards may be seen from. A large song is seen from as far as it needs. */
const FAR_OUT = 0.1;

/** `factor` times nearer, about `at` on the canvas, or its middle: the one way a hand, a key or a word zooms. */
export function zoomBy(factor: number, at?: Position): void {
    const { zoom, zoomTo, canvasRect } = useCanvasStore.getState();
    const wanted = zoom * factor;
    // The cards are only measured where it matters. A canvas that is further out than that already stays there.
    const least = factor < 1 && wanted < FAR_OUT ? Math.min(zoom, FAR_OUT, wholeZoom() * AWAY) : 0;
    zoomTo(Math.max(wanted, least), at ?? { x: canvasRect.width / 2, y: canvasRect.height / 2 });
}
