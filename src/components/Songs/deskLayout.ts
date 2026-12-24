/** How the songs lie beside each other: sheets of the shape of the window, as large as they can be with all of them in sight. */

/** Around the sheets, between them, and for the name under each. */
const MARGIN = 72;
export const GAP = 44;
export const NAME = 44;
/** What the fresh sheets at the foot take. */
export const FOOT = 196;
const LARGEST = 560;
const SMALLEST = 236;

export interface DeskLayout {
    columns: number;
    /** How wide a sheet is, and how high. */
    width: number;
    height: number;
}

export function deskLayout(count: number, view: { width: number; height: number }): DeskLayout {
    const room = Math.max(SMALLEST, view.width - 2 * MARGIN);
    const most = Math.max(1, Math.floor((room + GAP) / (SMALLEST + GAP)));
    const shape = view.height / view.width;
    let columns = 1;
    let width = 0;
    for (; ; columns++) {
        width = Math.min(LARGEST, (room - (columns - 1) * GAP) / columns);
        const rows = Math.ceil(count / columns);
        const height = MARGIN + rows * (width * shape + NAME) + (rows - 1) * (GAP / 2);
        if (height <= view.height - FOOT || columns === most) break;
    }
    return { columns: Math.min(columns, Math.max(1, count)), width: Math.floor(width), height: Math.floor(width * shape) };
}
