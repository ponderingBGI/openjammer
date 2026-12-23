/**
 * Where the song's transport is, as its engine says it: the frame the
 * arrangement store takes (`receiveTransportFrame`). On the core,
 * `core/coreSong.ts` makes one from the served transport's status.
 */
export interface TransportFrame {
    sample: number;
    tick: number;
    bar: number;
    beat: number;
    phase: number;
    /** 0 stopped, 1 playing, 3 and 4 rolling through a count-in or a loop, 5 recording armed. */
    motion: number;
    rec: boolean;
    loop_on: boolean;
}

/** The `motion` of a song that counts in: it rolls, and stands where it will begin. */
export const COUNTING_IN = 3;

/** Whether a frame's `motion` says the song is moving. */
export function isRollingMotion(motion: number): boolean {
    return motion === 1 || motion === 3 || motion === 4;
}
