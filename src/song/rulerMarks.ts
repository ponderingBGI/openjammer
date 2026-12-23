import type { GridUnit } from '../store/editingContextStore';

/** Which bars get a line and a number, and whether the beats do. What lies between the beats is one cell of the grid (`gridTicks`). */
export interface GridLadder {
    barStride: number;
    labelStride: number;
    drawBeats: boolean;
}

export function getGridLadder(pxPerBar: number, beatsPerBar: number, gridUnit: GridUnit): GridLadder {
    const barStride = pxPerBar >= 6 ? 1 : pxPerBar >= 3 ? 4 : 16;
    const labelStride = pxPerBar >= 34 ? 1 : pxPerBar >= 9 ? 4 : pxPerBar >= 3 ? 16 : 64;
    const drawBeats = gridUnit !== 'none' && pxPerBar / beatsPerBar >= 12;
    return { barStride, labelStride, drawBeats };
}

export function crispLineX(x: number): number {
    return Math.round(x) + 0.5;
}
