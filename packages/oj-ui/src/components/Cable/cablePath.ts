/** A point in canvas coordinates — the center of a port. */
export interface CablePoint {
    x: number;
    y: number;
}

/** How a cable hangs: the two control points of its curve. */
export interface CableHang {
    a: CablePoint;
    b: CablePoint;
}

/** The rope a cable has to spare beyond the straight way, and how fast a longer way takes it up. */
const SLACK = 46;
const TAUT = 520;

/**
 * Where a cable between two sockets comes to rest. It leaves each socket
 * sideways, as a plug does, and hangs between them: most when they are a
 * hand apart, less the further it is pulled, and hardly at all when they
 * nearly touch.
 */
export function cableHang(start: CablePoint, end: CablePoint): CableHang {
    const reach = Math.min(Math.abs(end.x - start.x) / 2, 100);
    const way = Math.hypot(end.x - start.x, end.y - start.y);
    const sag = SLACK * Math.min(1, way / 160) * Math.exp(-Math.max(0, way - 160) / TAUT);
    return {
        a: { x: start.x + reach, y: start.y + sag },
        b: { x: end.x - reach, y: end.y + sag },
    };
}

/**
 * The one home of a cable's `d`: from socket to socket, at rest unless `hang`
 * says where it swings now.
 */
export function cablePath(start: CablePoint, end: CablePoint, { a, b }: CableHang = cableHang(start, end)): string {
    return `M ${start.x} ${start.y} C ${a.x} ${a.y}, ${b.x} ${b.y}, ${end.x} ${end.y}`;
}

/** The point of the cable at `t` (0 at its start, 1 at its end), and its unit normal there. */
export function cablePoint(start: CablePoint, end: CablePoint, { a, b }: CableHang, t: number): CablePoint & { nx: number; ny: number } {
    const s = 1 - t;
    const at = (p: number, q: number, r: number, z: number) => s * s * s * p + 3 * s * s * t * q + 3 * s * t * t * r + t * t * t * z;
    const slope = (p: number, q: number, r: number, z: number) => s * s * (q - p) + 2 * s * t * (r - q) + t * t * (z - r);
    const dx = slope(start.x, a.x, b.x, end.x);
    const dy = slope(start.y, a.y, b.y, end.y);
    const long = Math.hypot(dx, dy) || 1;
    return { x: at(start.x, a.x, b.x, end.x), y: at(start.y, a.y, b.y, end.y), nx: -dy / long, ny: dx / long };
}

/**
 * A strand of a bundle, from its socket to where it joins the rope: it leaves
 * the socket sideways and runs into the rope the way the rope goes there,
 * `toward` its nearest control point, so the two are one line however it swings.
 */
export function strandPath(socket: CablePoint, join: CablePoint, toward: CablePoint): string {
    const half = (join.x - socket.x) / 2;
    const long = Math.hypot(toward.x - join.x, toward.y - join.y) || 1;
    const back = Math.abs(half) / long;
    return `M ${socket.x} ${socket.y} C ${socket.x + half} ${socket.y}, ${join.x - (toward.x - join.x) * back} ${join.y - (toward.y - join.y) * back}, ${join.x} ${join.y}`;
}

/** How far past the outermost socket the strands meet the rope. */
const JOIN = 56;

const mean = (points: readonly CablePoint[], axis: 'x' | 'y') => points.reduce((sum, p) => sum + p[axis], 0) / points.length;

const near = (a: CablePoint, b: CablePoint) => Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;

/**
 * Where a bundle's rope runs and its strands meet it. Between two cards at
 * rest all of its wires run from one socket to one socket: that is `one`
 * cable, with no strands.
 */
export function bundleGeometry(wires: readonly { start: CablePoint; end: CablePoint }[]): { ropeStart: CablePoint; ropeEnd: CablePoint; one: boolean } {
    const first = wires[0]!;
    if (wires.every((w) => near(w.start, first.start) && near(w.end, first.end))) return { ropeStart: first.start, ropeEnd: first.end, one: true };
    const starts = wires.map((w) => w.start);
    const ends = wires.map((w) => w.end);
    const right = Math.max(...starts.map((p) => p.x));
    const left = Math.min(...ends.map((p) => p.x));
    // Two nodes close together: the strands take a third of the gap each, so the rope never runs backwards.
    const join = left > right ? Math.min(JOIN, (left - right) / 3) : JOIN;
    return { ropeStart: { x: right + join, y: mean(starts, 'y') }, ropeEnd: { x: left - join, y: mean(ends, 'y') }, one: false };
}
