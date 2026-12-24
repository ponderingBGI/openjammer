import type { Flight } from '../../store/canvasStore';

/**
 * How far away the cards are seen from: undefined near by, then 1 to 6.
 * The names on them grow as the cards get smaller, as those on a map do
 * (`NodeCanvas.css`), so that a large patch can be read as a whole. In steps,
 * not with every frame of a zoom: each is a change of style for all cards (`turnCards.ts`).
 */
const STEPS = [0.72, 0.52, 0.36, 0.22, 0.11, 0.055];

export const farness = (zoom: number): number | undefined => STEPS.filter((step) => zoom < step).length || undefined;

/** So far that nothing on a card could be read or pressed: it is a tile with its picture and its name (`FarCards.tsx`). */
export const isFar = (zoom: number): boolean => zoom < STEPS[3]!;

/**
 * How large the cables and the tiles are painted at this zoom, in halves of a doubling: never
 * smaller than they are seen. Each lie in one drawing as large as the patch, and WebKit paints
 * what lies in a zoomed layer at its full size: seen from afar, up to a hundred times as
 * many pixels as there are on the screen, whenever one of them moved. In steps, so that
 * a zoom has them painted anew now and then and not with every frame.
 */
export const paintedAt = (zoom: number): number => 2 ** (Math.ceil(Math.log2(zoom) * 2 - 1e-6) / 2);

/** The same for the canvas as it is now. In flight the steps are wide, and what goes by is at most twice too large or too small for a moment. */
export const paintedNow = ({ zoom, flight }: { zoom: number; flight: Flight | null }): number => (flight ? 4 ** Math.round(Math.log2(zoom) / 2) : paintedAt(zoom));
