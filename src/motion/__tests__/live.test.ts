import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { everyLive, everyLiveInCard, liveAmong, MANY_CARDS, nextLive, restCards } from '../live';

/** Frames of a screen that shows `hertz` pictures a second. Returns how many of them were asked for. */
let frames = new Map<number, (now: number) => void>();
let now = 0;
let id = 0;
function run(ms: number, hertz = 60): number {
    let asked = 0;
    for (const until = now + ms; now < until; now += 1000 / hertz) {
        vi.advanceTimersByTime(1000 / hertz);
        const due = [...frames.values()];
        frames = new Map();
        asked += due.length;
        for (const call of due) call(now);
    }
    return asked;
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.stubGlobal('requestAnimationFrame', (call: (now: number) => void) => { frames.set(++id, call); return id; });
    vi.stubGlobal('cancelAnimationFrame', (which: number) => frames.delete(which));
});
afterEach(() => {
    liveAmong(0);
    restCards(false);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe('the clock of what moves with the sound', () => {
    it('gives all that move the same pictures, 60 a second, and asks for none when nothing moves', () => {
        const drawn = [0, 0];
        const stops = drawn.map((_, i) => everyLive(() => { drawn[i]!++; return false; }));
        expect(run(1000)).toBeLessThan(63);
        expect(drawn[0]).toBeGreaterThan(55);
        expect(drawn[1]).toBe(drawn[0]);
        for (const stop of stops) stop();
        expect(run(500)).toBe(0);
    });

    it('draws no more often on a screen that is faster', () => {
        let drawn = 0;
        const stop = everyLive(() => { drawn++; return false; });
        run(1000, 165);
        stop();
        expect(drawn).toBeGreaterThan(40);
        expect(drawn).toBeLessThan(75);
    });

    it('takes half as many pictures among many cards, and asks for no frame between two', () => {
        liveAmong(MANY_CARDS + 1);
        let passed = 0;
        const stop = everyLive((seconds) => { passed += seconds; return false; });
        const asked = run(2000);
        stop();
        expect(asked).toBeGreaterThan(50);
        expect(asked).toBeLessThan(75);
        // Fewer pictures, and the same way.
        expect(passed).toBeGreaterThan(1.8);
        expect(passed).toBeLessThan(2.1);
    });

    it('waits as long as it is told to, and can be called off', () => {
        const [late, never] = [vi.fn(), vi.fn()];
        nextLive(late, 500);
        nextLive(never, 100)();
        expect(run(400)).toBe(0);
        run(200);
        expect(late).toHaveBeenCalledTimes(1);
        expect(never).not.toHaveBeenCalled();
    });

    it('lets what is drawn in cards rest while they are seen from far away, and go on from there', () => {
        let [inCard, beside] = [0, 0];
        let steps: number[] = [];
        const stops = [
            everyLiveInCard((seconds) => { inCard++; steps.push(seconds); return false; }),
            everyLive(() => { beside++; return false; }),
        ];
        run(200);
        restCards(true);
        run(100);
        const [before, was] = [inCard, beside];
        run(3000);
        expect(inCard).toBe(before);
        expect(beside).toBeGreaterThan(was + 100);
        steps = [];
        restCards(false);
        run(200);
        expect(inCard).toBeGreaterThan(before + 5);
        // The first step is as long as it rested, and only that one.
        expect(steps[0]).toBeGreaterThan(2.9);
        expect(steps[0]).toBeLessThan(3.2);
        expect(Math.max(...steps.slice(1))).toBeLessThan(0.1);
        for (const stop of stops) stop();
        expect(run(500)).toBe(0);
    });

    it('does not wake what was called off while the cards rested', () => {
        let drawn = 0;
        restCards(true);
        everyLiveInCard(() => { drawn++; return false; })();
        restCards(false);
        expect(run(300)).toBe(0);
        expect(drawn).toBe(0);
    });

    it('waits as long as it is told to until something will have moved', () => {
        let drawn = 0;
        const stop = everyLive(() => { drawn++; return 200; });
        run(2000);
        stop();
        expect(drawn).toBeGreaterThan(7);
        expect(drawn).toBeLessThan(12);
    });
});
