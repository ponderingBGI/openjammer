/**
 * How far away the cards are seen from: undefined near by, then 1 to 6.
 * The names on them grow as the cards get smaller, as those on a map do
 * (`NodeCanvas.css`), so that a large patch can be read as a whole. In steps,
 * not with every frame of a zoom: each is one change of style for all cards.
 */
const STEPS = [0.72, 0.52, 0.36, 0.22, 0.11, 0.055];

export const farness = (zoom: number): number | undefined => STEPS.filter((step) => zoom < step).length || undefined;

/** So far that nothing on a card could be read or pressed: it is a tile with its picture and its name (`FarCards.tsx`). */
export const isFar = (zoom: number): boolean => zoom < STEPS[3]!;
