/** Where the cables run that are drawn now. */

import type { Position } from '../engine/types';
import { useCanvasStore } from '../store/canvasStore';

/** How finely a cable is walked, in its own pixels. */
const STEP = 6;

/** Points along a cable's path, in the path's own pixels. */
export function pointsAlong(path: SVGPathElement, step = STEP): Position[] {
    const long = path.getTotalLength();
    const steps = Math.max(1, Math.ceil(long / step));
    return Array.from({ length: steps + 1 }, (_, i) => path.getPointAtLength((long * i) / steps));
}

/** Points along every cable on the screen, in canvas units, near enough to each other that no card slips between two. */
export function cablesOnScreen(): Position[] {
    const { screenToCanvas } = useCanvasStore.getState();
    return [...document.querySelectorAll<SVGPathElement>('.oj-cable__hit')].flatMap((path) => {
        const matrix = path.getScreenCTM?.();
        return matrix ? pointsAlong(path, 4 * STEP).map((point) => screenToCanvas(new DOMPoint(point.x, point.y).matrixTransform(matrix))) : [];
    });
}
