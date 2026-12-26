/**
 * When a note was played. The engine says it as the frame that was heard then
 * (`heard=`), and this page may read it late: it was drawing. What was played
 * evenly stays even, however busy the page is.
 *
 * The two clocks are laid on each other where a word came quickest: that one
 * waited least.
 */

import type { CoreSession } from './CoreSession';

/** The engine is asked for its time as it comes, and again after this: a page is at its busiest as a song opens. */
const ASKED_MS = [0, 700, 2500];
/** After so long the clocks may have drifted apart, and it is asked again: its answer waits less than a note may have. */
const LONG_MS = 20_000;
/** How fast they are thought to drift apart: a card's clock is up to this much slower or faster. */
const DRIFT = 2e-4;
/** So much later than it was due, it is not late: the engine counts from elsewhere now, and nobody said so. A page may well stand still for a while. */
const ELSEWHERE_MS = 60_000;

export function noteClock(session: Pick<CoreSession, 'time' | 'on' | 'status'>): { at: (words: readonly string[]) => number; stop: () => void } {
    let rate = 0;
    /** What the clock of this page is ahead of the frames, in milliseconds, and when that was found. */
    let ahead: number | undefined;
    let found = 0;
    let asked = 0;
    let timers: ReturnType<typeof setTimeout>[] = [];
    const meet = (frame: number, now: number): number => {
        const ms = (frame * 1000) / rate;
        const is = now - ms;
        const was = ahead === undefined || is - ahead > ELSEWHERE_MS ? Infinity : ahead + (now - found) * DRIFT;
        [ahead, found] = [Math.min(is, was), now];
        return ms + ahead;
    };
    const ask = async () => {
        asked = performance.now();
        const time = await session.time();
        if (!time?.rate) return;
        // Counted at another rate, no frame is where it was.
        if (time.rate !== rate) [rate, ahead] = [time.rate, undefined];
        meet(time.heard, performance.now());
    };
    const begin = () => {
        timers.forEach(clearTimeout);
        [rate, ahead] = [0, undefined];
        timers = ASKED_MS.map((ms) => setTimeout(() => void ask(), ms));
    };
    const offs = [
        session.on('status', (status) => { if (status === 'live') begin(); }),
        session.on('audioChanged', begin),
    ];
    if (session.status === 'live') begin();
    return {
        at: (words) => {
            const now = performance.now();
            const frame = Number(words.find((word) => word.startsWith('heard='))?.slice('heard='.length) ?? NaN);
            if (!rate || !Number.isFinite(frame)) return now;
            if (now - asked > LONG_MS) void ask();
            return Math.min(now, meet(frame, now));
        },
        stop: () => { timers.forEach(clearTimeout); offs.forEach((off) => off()); },
    };
}
