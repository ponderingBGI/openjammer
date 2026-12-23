/**
 * Where the steps of a sequencer lie on its card (`StepGrid.tsx`): a column for
 * each step, a note as high as its pitch, and under them how many are played.
 */

export const STEPS = 8;
export const WIDTH = 272;
export const COLUMN = WIDTH / STEPS;
/** How high the notes are drawn, and the strip under them with the length. */
export const GRID = 136;
export const STRIP = 16;
export const HEIGHT = GRID + STRIP;

/** The keys that are drawn: from `low`, `span` half steps up. */
export interface View {
    low: number;
    span: number;
}

const TWO_OCTAVES = 24;
const HIGHEST = 127;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/**
 * The keys to draw so that every note is seen: two octaves, more only when the
 * notes need it. A view that shows them all already (`was`) stays, so that
 * nothing moves under the hand; else it goes no further than it must.
 */
export function viewOf(keys: readonly number[], was?: View): View {
    const low = keys.length ? Math.min(...keys) : 60;
    const high = keys.length ? Math.max(...keys) : 60;
    if (was && low >= was.low && high <= was.low + was.span) return was;
    const span = Math.max(was?.span ?? TWO_OCTAVES, high - low);
    const from = !was ? 12 * Math.floor(low / 12) : Math.min(low, was.low);
    return { low: clamp(Math.max(from, high - span), 0, HIGHEST - span), span };
}

const rowOf = (view: View) => GRID / (view.span + 1);
/** The middle of a key's row. */
export const yOf = (key: number, view: View): number => (view.low + view.span - key + 0.5) * rowOf(view);
/** The key at a height, also above and below what is drawn. */
export const keyAt = (y: number, view: View): number => clamp(view.low + view.span - Math.floor(y / rowOf(view)), 0, HIGHEST);
/** The step at a place, also past the sides. */
export const stepAt = (x: number): number => clamp(Math.floor(x / COLUMN), 0, STEPS - 1);
/** The length whose end is nearest to a place. */
export const lengthAt = (x: number): number => clamp(Math.round(x / COLUMN), 1, STEPS);

/** The steps a hand passed on its way, without the one it came from, each at the height it was there: a quick hand leaves no gaps. */
export function passed(from: readonly [x: number, y: number], to: readonly [x: number, y: number]): Array<[step: number, y: number]> {
    const [first, last] = [stepAt(from[0]), stepAt(to[0])];
    if (first === last) return [[last, to[1]]];
    const on = Math.sign(last - first);
    return Array.from({ length: Math.abs(last - first) }, (_, i): [number, number] => {
        const step = first + on * (i + 1);
        if (step === last) return [step, to[1]];
        const part = ((step + 0.5) * COLUMN - from[0]) / (to[0] - from[0]);
        return [step, from[1] + (to[1] - from[1]) * part];
    });
}
