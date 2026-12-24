/**
 * How far away the cards are seen from: undefined near by, then 1 to 3.
 * The names on them grow as the cards get smaller, as those on a map do
 * (`NodeCanvas.css`), so that a large patch can be read as a whole. In steps,
 * not with every frame of a zoom: each is one change of style for all cards.
 */
export const farness = (zoom: number): 1 | 2 | 3 | undefined => (zoom < 0.36 ? 3 : zoom < 0.52 ? 2 : zoom < 0.72 ? 1 : undefined);
