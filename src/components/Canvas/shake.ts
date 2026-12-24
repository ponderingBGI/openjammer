/**
 * Whether what a hand carries is shaken: it turns round three times within a
 * moment, with a real stroke before each. A hand that overshoots its place
 * and comes back turns once, or twice.
 */

import type { Position } from '../../engine/types';

/** How long a stroke is at least, and how far back it goes before it counts as turned, in pixels on the screen. */
const STROKE = 28;
const BACK = 12;
const TURNS = 3;
/** Milliseconds. */
const WITHIN = 700;

const far = (a: Position, b: Position) => Math.hypot(a.x - b.x, a.y - b.y);

export class Shake {
    /** Where the stroke began, and the furthest it got. */
    private from: Position | null = null;
    private furthest: Position = { x: 0, y: 0 };
    private turns: number[] = [];

    /** The hand is here now. Whether that makes it a shake; then it begins anew. */
    to(at: Position, now: number): boolean {
        if (!this.from) {
            this.from = this.furthest = at;
            return false;
        }
        const reached = far(this.furthest, this.from);
        if (far(at, this.from) >= reached) {
            this.furthest = at;
            return false;
        }
        if (reached < STROKE || far(at, this.furthest) < BACK) return false;
        this.turns = [...this.turns.filter((turned) => now - turned < WITHIN), now];
        this.from = this.furthest;
        this.furthest = at;
        if (this.turns.length < TURNS) return false;
        this.turns = [];
        return true;
    }
}
