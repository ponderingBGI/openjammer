/**
 * How far away the cards are seen from: undefined near by, then 1 to 3.
 * The names on them grow as the cards get smaller, as those on a map do
 * (`NodeCanvas.css`), so that a large patch can be read as a whole. In steps,
 * not with every frame of a zoom: each is one change of style for all cards.
 */
export const farness = (zoom: number): 1 | 2 | 3 | undefined => (zoom < 0.36 ? 3 : zoom < 0.52 ? 2 : zoom < 0.72 ? 1 : undefined);

/**
 * How large the cables are painted at this zoom, in halves of a doubling: never smaller
 * than they are seen. They lie in one drawing as large as the patch, and WebKit paints
 * what lies in a zoomed layer at its full size: seen from afar, up to a hundred times as
 * many pixels as there are on the screen, whenever one of them moved. In steps, so that
 * a zoom has them painted anew now and then and not with every frame.
 */
export const paintedAt = (zoom: number): number => 2 ** (Math.ceil(Math.log2(zoom) * 2 - 1e-6) / 2);
