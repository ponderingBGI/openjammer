/**
 * The cable a pointer means. A cable is pressed on a band wider than its line,
 * so where two lie close together the bands overlap, and the one drawn last
 * would always be taken. The one whose line is nearest is meant.
 */

import type { Position } from '../../engine/types';

/** How finely a cable is walked, in its own pixels. */
const STEP = 6;

export function pointsAlong(path: SVGPathElement): Position[] {
    const long = path.getTotalLength();
    const steps = Math.max(1, Math.ceil(long / STEP));
    return Array.from({ length: steps + 1 }, (_, i) => path.getPointAtLength((long * i) / steps));
}

/** How far `at` is from a line through these points. */
export function distanceToLine(points: readonly Position[], at: Position): number {
    let least = Infinity;
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1]!, points[i]!];
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const along = Math.max(0, Math.min(1, ((at.x - a.x) * dx + (at.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        least = Math.min(least, Math.hypot(a.x + dx * along - at.x, a.y + dy * along - at.y));
    }
    return least;
}

function distanceToPath(path: SVGPathElement, x: number, y: number): number {
    const matrix = path.getScreenCTM();
    if (!matrix) return Infinity;
    const at = new DOMPoint(x, y).matrixTransform(matrix.inverse());
    return distanceToLine(pointsAlong(path), at);
}

/**
 * Of the cables (`[data-cable]`) whose bands lie over each other at a screen
 * point, the nearest one's key; undefined where there is only one, or none.
 * Looked for in the whole pixel: a mouse event leaves out the fraction, and
 * the press that follows does not, which counts at the edge of a band.
 */
export function nearestCable(x: number, y: number): string | undefined {
    const found = new Map<string, number>();
    const here = new Set([[x, y], [x + 1, y], [x, y + 1], [x + 1, y + 1]].flatMap(([x, y]) => document.elementsFromPoint(x!, y!)));
    for (const element of here) {
        const key = element instanceof SVGPathElement ? element.closest<SVGGElement>('[data-cable]')?.dataset.cable : undefined;
        if (key !== undefined) found.set(key, Math.min(found.get(key) ?? Infinity, distanceToPath(element as SVGPathElement, x, y)));
    }
    return found.size < 2 ? undefined : [...found].sort(([, a], [, b]) => a - b)[0]![0];
}
