export type DragAxis = 'horizontal' | 'vertical';

/**
 * How many 60 Hz frames `elapsedMs` is worth, for an auto-scroll speed given
 * per frame. Never more than eight (a browser that paints at 7.5 Hz still
 * keeps pace), so a page that was away for a while does not jump when it
 * paints again.
 */
export function autoScrollFrames(elapsedMs: number): number {
    return Math.min(8, Math.max(0, elapsedMs) / (1000 / 60));
}

export function autoScrollDelta(pointer: number, start: number, end: number): number {
    const edge = 28;
    if (pointer < start) return -Math.min(22, 4 + (start - pointer) * 0.18);
    if (pointer > end) return Math.min(22, 4 + (pointer - end) * 0.18);
    if (pointer < start + edge) return -Math.max(0, (start + edge - pointer) / edge * 8);
    if (pointer > end - edge) return Math.max(0, (pointer - (end - edge)) / edge * 8);
    return 0;
}

/** How far from its edges a clip is trimmed, and no longer moved: always less than half of it. */
export function clipEdgeZone(width: number, pointerType = 'mouse'): number {
    return Math.min(pointerType === 'touch' ? 18 : 10, width / 4);
}
