/** How notes lie around the beat: what makes straight ones swing, and even ones sound played. */

/**
 * Where a place in the song comes to lie when every second step of `step`
 * ticks is late: `share` is how much of two steps the first takes, 0.5 for
 * straight and 0.667 for a shuffle. What lies between is stretched along, so
 * a note still ends where the next begins.
 */
export function swung(tick: number, step: number, share: number): number {
    const pair = Math.floor(tick / (step * 2)) * step * 2;
    const at = (tick - pair) / step;
    return pair + Math.round(2 * step * (at < 1 ? at * share : share + (at - 1) * (1 - share)));
}

/** Where a place that {@link swung} moved had been. */
export function unswung(tick: number, step: number, share: number): number {
    const pair = Math.floor(tick / (step * 2)) * step * 2;
    const at = (tick - pair) / (step * 2);
    return pair + step * (at < share ? at / share : 1 + (at - share) / (1 - share));
}

/** A shuffle: the first of two is twice as long as the second. */
export const SHUFFLE = 2 / 3;

/**
 * What swings in notes at these places of the song: eighths, or sixteenths
 * where they are played. It is what they lie closest to, `late` when that is
 * a shuffle already.
 */
export function swingIn(ticks: readonly number[], ticksPerBeat: number): { step: number; late: boolean } {
    const off = (step: number, share: number) => ticks.reduce((sum, tick) => {
        const near = Math.round(tick / step);
        return sum + Math.min(...[near - 1, near, near + 1].map((n) => Math.abs(swung(n * step, step, share) - tick)));
    }, 0) / step;
    return [ticksPerBeat / 2, ticksPerBeat / 4]
        .flatMap((step) => [{ step, late: false, off: off(step, 0.5) }, { step, late: true, off: off(step, SHUFFLE) }])
        .reduce((best, one) => (one.off < best.off ? one : best));
}

/** A number from -1 to 1 for the `nth` thing about a note, small ones more often: the same each time for the same note. */
export function wander(tick: number, pitch: number, nth: number): number {
    let mixed = Math.imul(Math.round(tick) + 1, 0x9e3779b1) ^ Math.imul(pitch + 1 + nth * 131, 0x85ebca6b);
    const next = () => {
        mixed = Math.imul(mixed ^ (mixed >>> 15), 0x2c1b3c6d);
        mixed = Math.imul(mixed ^ (mixed >>> 12), 0x297a2d39);
        return ((mixed ^ (mixed >>> 15)) >>> 0) / 2 ** 32;
    };
    return next() - next();
}

/**
 * Notes as a hand plays them: up to `ticks` beside their places in the song,
 * and up to `hard` softer or harder. None comes before `from`, where its clip
 * begins and it would not be heard, unless it lies there already. What comes
 * early cuts off the same key before it, and never runs into it.
 */
export function loosened<N extends { at: number; durTick: number; pitch: number; vel?: number }>(notes: readonly N[], { ticks, hard, from }: { ticks: number; hard: number; from: number }): N[] {
    const next = new Map<number, number>();
    const played = notes.map((note) => ({
        ...note,
        at: Math.max(note.at + Math.round(wander(note.at, note.pitch, 0) * ticks), Math.min(note.at, from)),
        vel: Math.max(1, Math.min(127, Math.round((note.vel ?? 96) + wander(note.at, note.pitch, 1) * hard))),
    }));
    for (const note of [...played].sort((a, b) => b.at - a.at)) {
        note.durTick = Math.max(1, Math.min(note.durTick, (next.get(note.pitch) ?? Infinity) - note.at));
        next.set(note.pitch, note.at);
    }
    return played;
}
