import type { CableHang, CablePoint } from './cablePath';

/** How a cable looks this moment. */
export interface CableLook {
    /** The rope itself: what is pressed, and where its count sits. */
    line: string;
    /** The rope with what travels in it. The same as `line` when nothing does. */
    wire: string;
    /** How much it carries, 0..1: it thickens, brightens and glows with it. */
    signal: number;
    /** Where the rope swings now: a bundle's strands run into it from there. */
    hang: CableHang;
    /** The middle of the rope. */
    middle: CablePoint;
}

/**
 * Draws a cable without a render. A swinging cable and the sound in it change
 * on every frame, so the owner writes them here from one shared animation
 * frame, as it does for a `Meter`. What is drawn stays until the next draw;
 * a render with other ends puts the cable at rest between them.
 */
export interface CableHandle {
    draw(look: CableLook): void;
}

/** Write a look onto the parts of a cable. */
export function drawCable(look: CableLook, group: SVGElement | null, hit: SVGElement | null, glow: SVGElement | null, wire: SVGElement | null): void {
    group?.style.setProperty('--oj-cable-signal', Math.max(0, Math.min(1, look.signal)).toFixed(3));
    // What travels in a cable does not move the rope, and what is only written again is painted again.
    for (const [part, d] of [[hit, look.line], [glow, look.wire], [wire, look.wire]] as const) {
        if (part && part.getAttribute('d') !== d) part.setAttribute('d', d);
    }
}
