/**
 * Which tool of the ring a hand points at. Only the way counts, not how far:
 * a short flick and a long one mean the same, so it can be done unseen.
 */

/** From the middle of the ring to the middle of a tool. */
export const RADIUS = 62;
/** Nearer than this is the middle, and no tool. */
export const STILL = 22;
/** Further than this is past the ring: the hand wants something else. */
export const PAST = 132;
/** How far off a tool's own way still means it, in degrees. */
const BESIDE = 40;

/** The way from the middle to a place, in degrees from straight up, clockwise. */
export const wayOf = (dx: number, dy: number): number => (Math.atan2(dx, -dy) * 180) / Math.PI;

/** The shortest turn from one way to another, -180 to 180. */
export const turn = (from: number, to: number): number => ((((to - from + 180) % 360) + 360) % 360) - 180;

/** The tool that lies the way the hand is, or -1 for none. */
export function aimedAt(ways: readonly number[], dx: number, dy: number): number {
    const far = Math.hypot(dx, dy);
    if (far < STILL || far > PAST) return -1;
    const way = wayOf(dx, dy);
    const off = ways.map((own) => Math.abs(turn(own, way)));
    const nearest = Math.min(...off);
    return nearest <= BESIDE ? off.indexOf(nearest) : -1;
}
