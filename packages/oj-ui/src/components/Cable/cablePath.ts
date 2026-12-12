/** A point in canvas coordinates — the center of a port. */
export interface CablePoint {
    x: number;
    y: number;
}

/**
 * Build the cubic-bézier `d` string for a cable. Control points are pushed
 * horizontally out from each end by half the run (capped), giving the gentle
 * S-curve a patch cable settles into. This is the one home for the math that
 * `ConnectionPath` and `renderTempConnection` used to duplicate.
 */
export function cablePath(start: CablePoint, end: CablePoint): string {
    const dx = end.x - start.x;
    const controlOffset = Math.min(Math.abs(dx) / 2, 100);
    return (
        `M ${start.x} ${start.y} ` +
        `C ${start.x + controlOffset} ${start.y}, ` +
        `${end.x - controlOffset} ${end.y}, ` +
        `${end.x} ${end.y}`
    );
}

/** How far past the outermost socket the strands meet the rope. */
const JOIN = 56;

const mean = (points: readonly CablePoint[], axis: 'x' | 'y') => points.reduce((sum, p) => sum + p[axis], 0) / points.length;

/** Where a bundle's rope runs, its strands meet it, and its count sits. */
export function bundleGeometry(wires: readonly { start: CablePoint; end: CablePoint }[]) {
    const starts = wires.map((w) => w.start);
    const ends = wires.map((w) => w.end);
    const right = Math.max(...starts.map((p) => p.x));
    const left = Math.min(...ends.map((p) => p.x));
    // Two nodes close together: the strands take a third of the gap each, so the rope never runs backwards.
    const join = left > right ? Math.min(JOIN, (left - right) / 3) : JOIN;
    const ropeStart = { x: right + join, y: mean(starts, 'y') };
    const ropeEnd = { x: left - join, y: mean(ends, 'y') };
    // The bézier's own middle (t = 1/2), so the count sits on the rope at any slope.
    const offset = Math.min(Math.abs(ropeEnd.x - ropeStart.x) / 2, 100);
    const middle = {
        x: (ropeStart.x + 3 * (ropeStart.x + offset) + 3 * (ropeEnd.x - offset) + ropeEnd.x) / 8,
        y: (ropeStart.y + 3 * ropeStart.y + 3 * ropeEnd.y + ropeEnd.y) / 8,
    };
    return { ropeStart, ropeEnd, middle };
}
