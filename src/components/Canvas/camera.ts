/** Where a level is on screen: `screen = k * canvas + (x, y)`. */
export interface Camera {
    x: number;
    y: number;
    k: number;
}

export const STILL: Camera = { x: 0, y: 0, k: 1 };

/** What `inner` shows, seen through `outer`. */
export const through = (outer: Camera, inner: Camera): Camera => ({
    x: outer.k * inner.x + outer.x,
    y: outer.k * inner.y + outer.y,
    k: outer.k * inner.k,
});

export const inverse = ({ x, y, k }: Camera): Camera => ({ x: -x / k, y: -y / k, k: 1 / k });

export const css = ({ x, y, k }: Camera): string => `translate(${x}px, ${y}px) scale(${k})`;

/**
 * The way from one view to another. It is one straight zoom about the one point
 * that both show at the same place, at an even speed to the eye, so nothing
 * swims past on the side.
 */
export function between(from: Camera, to: Camera, t: number): Camera {
    if (Math.abs(Math.log(to.k / from.k)) < 1e-3) {
        return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t, k: from.k + (to.k - from.k) * t };
    }
    const k = from.k * (to.k / from.k) ** t;
    const still = { x: (to.x - from.x) / (from.k - to.k), y: (to.y - from.y) / (from.k - to.k) };
    return { x: from.x + still.x * (from.k - k), y: from.y + still.y * (from.k - k), k };
}

/**
 * The dots of the paper at this camera. They come closer as you go in, and
 * between them new ones appear, so the paper never runs out however deep it goes.
 */
export function drawPaper(paper: HTMLElement, { x, y, k }: Camera): void {
    const fine = 10 * 2 ** (((Math.log2(k * 2) % 1) + 1) % 1);
    const wide = fine * 2;
    paper.style.backgroundSize = `${wide}px ${wide}px, ${fine}px ${fine}px`;
    // A dot sits in the middle of its tile: half a tile back, both sizes of tile put one on the same spot.
    paper.style.backgroundPosition = [wide, fine].map((tile) => `${x - tile / 2}px ${y - tile / 2}px`).join(', ');
    paper.style.setProperty('--oj-paper-fine', `${Math.round((fine / 10 - 1) * 100)}%`);
}
