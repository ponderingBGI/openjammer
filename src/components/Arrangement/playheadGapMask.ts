/** A vertical band of the line, in the line's own pixels from its top, where it is not drawn. */
export interface PlayheadGap { top: number; height: number }

/**
 * The mask that leaves the line out across each gap: opaque everywhere except
 * the given bands. `undefined` when there is nothing to mask, so the common case
 * carries no mask at all. A mask reads only alpha, so `black` and `transparent`
 * here are coverage (drawn / not drawn), not colours.
 */
export function playheadGapMask(gaps: readonly PlayheadGap[] | undefined, height: number): string | undefined {
    const bands = (gaps ?? [])
        .map((gap) => ({ from: Math.max(0, gap.top), to: Math.min(height, gap.top + gap.height) }))
        .filter((band) => band.to > band.from)
        .sort((a, b) => a.from - b.from);
    if (!bands.length) return undefined;
    const stops = bands.map((band) => `black ${band.from}px, transparent ${band.from}px, transparent ${band.to}px, black ${band.to}px`);
    return `linear-gradient(to bottom, ${stops.join(', ')})`;
}
