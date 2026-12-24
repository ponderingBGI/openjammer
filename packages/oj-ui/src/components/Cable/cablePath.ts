/** A point in canvas coordinates — the center of a port. */
export interface CablePoint {
    x: number;
    y: number;
}

/** How a cable hangs: the two control points of its curve. */
export interface CableHang {
    a: CablePoint;
    b: CablePoint;
    /** One that is laid around something: where it runs, point by point, and `a` and `b` say only how it leaves its sockets. */
    along?: readonly CablePoint[];
}

/** The rope a cable has to spare beyond the straight way, and how fast a longer way takes it up. */
const SLACK = 46;
const TAUT = 520;

/** Whether two cables are laid the same way. */
export const sameWay = (a: readonly CablePoint[] = [], b: readonly CablePoint[] = []): boolean =>
    a === b || (a.length === b.length && a.every((point, i) => point.x === b[i]!.x && point.y === b[i]!.y));

/** Into how many pieces a cable is cut that is laid around something. */
const PIECES = 96;

/** How round a cable turns that has to go back. */
const ROUND = 28;

/** From left to right: level at each of these points, and one curve from each to the next. */
const gliding = (points: readonly CablePoint[]): CablePoint[] =>
    points.slice(1).flatMap((end, i) => {
        const start = points[i]!;
        const reach = Math.min((end.x - start.x) / 2, 100);
        const hang = { a: { x: start.x + reach, y: start.y }, b: { x: end.x - reach, y: end.y } };
        const steps = Math.max(2, Math.ceil(Math.hypot(end.x - start.x, end.y - start.y) / 6));
        return Array.from({ length: steps }, (_, i) => cablePoint(start, end, hang, i / steps));
    });

/** Straight from point to point, each corner rounded. */
const rounded = (points: readonly CablePoint[]): CablePoint[] =>
    points.slice(0, -1).flatMap((corner, i) => {
        if (i === 0) return [corner];
        const [before, after] = [points[i - 1]!, points[i + 1]!];
        const [came, goes] = [before, after].map((other) => Math.hypot(other.x - corner.x, other.y - corner.y));
        const toward = (other: CablePoint, long: number, by: number) => ({ x: corner.x + ((other.x - corner.x) * by) / (long || 1), y: corner.y + ((other.y - corner.y) * by) / (long || 1) });
        const round = Math.min(ROUND, came! / 2, goes! / 2);
        const [a, b] = [toward(before, came!, round), toward(after, goes!, round)];
        return Array.from({ length: 9 }, (_, i) => {
            const t = i / 8;
            const [p, q, r] = [(1 - t) * (1 - t), 2 * t * (1 - t), t * t];
            return { x: p * a.x + q * corner.x + r * b.x, y: p * a.y + q * corner.y + r * b.y };
        });
    });

/** The line past these points, in pieces of one length. */
function laid(points: readonly CablePoint[]): CablePoint[] {
    const fine = points.every((point, i) => i === 0 || point.x > points[i - 1]!.x) ? gliding(points) : rounded(points);
    fine.push(points.at(-1)!);
    const far = [0];
    for (let i = 1; i < fine.length; i++) far.push(far[i - 1]! + Math.hypot(fine[i]!.x - fine[i - 1]!.x, fine[i]!.y - fine[i - 1]!.y));
    let at = 1;
    return Array.from({ length: PIECES + 1 }, (_, i) => {
        const want = (far.at(-1)! * i) / PIECES;
        while (at < fine.length - 1 && far[at]! < want) at++;
        const [a, b] = [fine[at - 1]!, fine[at]!];
        const part = Math.min(1, (want - far[at - 1]!) / (far[at]! - far[at - 1]! || 1));
        return { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part };
    });
}

/** The same cable as points, to be moved one by one. */
export const cableAlong = (start: CablePoint, end: CablePoint, hang: CableHang): CablePoint[] =>
    Array.from({ length: PIECES + 1 }, (_, i) => {
        const { x, y } = cablePoint(start, end, hang, i / PIECES);
        return { x, y };
    });

/**
 * Where a cable between two sockets comes to rest. It leaves each socket
 * sideways, as a plug does, and hangs between them: most when they are a
 * hand apart, less the further it is pulled, and hardly at all when they
 * nearly touch. One that is laid some `way` around things goes through its points.
 */
export function cableHang(start: CablePoint, end: CablePoint, way?: readonly CablePoint[]): CableHang {
    if (way?.length) {
        const [first, last] = [way[0]!, way.at(-1)!];
        return {
            a: { x: start.x + Math.min((first.x - start.x) / 2, 100), y: start.y },
            b: { x: end.x - Math.min((end.x - last.x) / 2, 100), y: end.y },
            along: laid([start, ...way, end]),
        };
    }
    const reach = Math.min(Math.abs(end.x - start.x) / 2, 100);
    const far = Math.hypot(end.x - start.x, end.y - start.y);
    const sag = SLACK * Math.min(1, far / 160) * Math.exp(-Math.max(0, far - 160) / TAUT);
    return {
        a: { x: start.x + reach, y: start.y + sag },
        b: { x: end.x - reach, y: end.y + sag },
    };
}

/**
 * The one home of a cable's `d`: from socket to socket, at rest unless `hang`
 * says where it swings now.
 */
export function cablePath(start: CablePoint, end: CablePoint, { a, b, along }: CableHang = cableHang(start, end)): string {
    return along ? smoothPath([start, ...along.slice(1, -1), end]) : `M ${start.x} ${start.y} C ${a.x} ${a.y}, ${b.x} ${b.y}, ${end.x} ${end.y}`;
}

/** A tenth of a pixel is enough, and a short number is quick to write and to read. */
const tenth = (at: number) => Math.round(at * 10) / 10;

/** A smooth line past these points, from the first to the last. */
export function smoothPath(points: readonly CablePoint[]): string {
    const last = points.at(-1)!;
    let path = `M ${points[0]!.x} ${points[0]!.y}`;
    for (let i = 1; i < points.length - 1; i++) {
        const [at, next] = [points[i]!, points[i + 1]!];
        const to = next === last ? last : { x: tenth((at.x + next.x) / 2), y: tenth((at.y + next.y) / 2) };
        path += ` Q ${tenth(at.x)} ${tenth(at.y)} ${to.x} ${to.y}`;
    }
    return path;
}

/** The point of the cable at `t` (0 at its start, 1 at its end), and its unit normal there. */
export function cablePoint(start: CablePoint, end: CablePoint, { a, b, along }: CableHang, t: number): CablePoint & { nx: number; ny: number } {
    if (along) {
        const at = t * (along.length - 1);
        const i = Math.min(along.length - 2, Math.floor(at));
        const [from, to] = [along[i]!, along[i + 1]!];
        const long = Math.hypot(to.x - from.x, to.y - from.y) || 1;
        return { x: from.x + (to.x - from.x) * (at - i), y: from.y + (to.y - from.y) * (at - i), nx: (from.y - to.y) / long, ny: (to.x - from.x) / long };
    }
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
