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
    /**
     * The same for an owner that draws the cable itself, with these strokes, the first at the
     * bottom: the cable is not seen here until the next {@link draw}, and is still pressed here.
     * `far` is how much wider a cable is seen from far away (`--oj-cable-far`).
     */
    lend(look: CableLook, far?: number): CableStroke[];
    /** The cable's own element. */
    readonly root: SVGGElement | null;
}

/** One line of a cable as it is painted: round at its ends and corners, in the colour of its kind. */
export interface CableStroke {
    d: string;
    width: number;
    opacity: number;
}

/** What a cable's lines measure without a signal and what the signal adds, as `Cable.css` has them. */
export const CABLE_LINES = {
    wire: { width: [2.5, 1.5], opacity: [0.5, 0.5] },
    bundled: { width: [4.5, 2], opacity: [0.5, 0.5] },
    strand: { width: [1.75, 0], opacity: [0.5, 0.5] },
    glow: { width: [4, 10], opacity: [0, 0.22] },
} as const;

const held = (signal: number) => Math.max(0, Math.min(1, signal));

export function strokeOf(line: keyof typeof CABLE_LINES, d: string, signal: number, far = 1): CableStroke {
    const { width, opacity } = CABLE_LINES[line];
    const now = held(signal);
    return { d, width: (width[0] + width[1] * now) * far, opacity: opacity[0] + opacity[1] * now };
}

/** Write a look onto the parts of a cable. */
export function drawCable(look: CableLook, group: SVGElement | null, hit: SVGElement | null, glow: SVGElement | null, wire: SVGElement | null): void {
    group?.style.setProperty('--oj-cable-signal', held(look.signal).toFixed(3));
    group?.removeAttribute('data-lent');
    // What travels in a cable does not move the rope, and what is only written again is painted again.
    for (const [part, d] of [[hit, look.line], [glow, look.wire], [wire, look.wire]] as const) {
        put(part, d);
    }
}

/** Somebody else draws it: only what is pressed goes along. */
export function lendCable(look: CableLook, group: SVGElement | null, hit: SVGElement | null): void {
    if (group && !group.hasAttribute('data-lent')) group.setAttribute('data-lent', '');
    put(hit, look.line);
}

function put(part: SVGElement | null, d: string): void {
    if (part && part.getAttribute('d') !== d) part.setAttribute('d', d);
}
