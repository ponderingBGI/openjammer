import { afterEach, describe, expect, it, vi } from 'vitest';
import { everyFrame, oncePainted, Pose, rubberBand, Spring, stepSpring } from '../spring';

const run = (offset: number, velocity: number, damping: number, step: number) => {
    let low = offset;
    let high = offset;
    for (let t = 0; t < 2; t += step) {
        [offset, velocity] = stepSpring(offset, velocity, step, 0.4, damping);
        low = Math.min(low, offset);
        high = Math.max(high, offset);
    }
    return { offset, velocity, low, high };
};

describe('stepSpring', () => {
    it('arrives, and with damping 1 never passes its target', () => {
        const { offset, velocity, low } = run(100, 0, 1, 1 / 60);
        expect(Math.abs(offset)).toBeLessThan(0.01);
        expect(Math.abs(velocity)).toBeLessThan(0.1);
        expect(low).toBeGreaterThanOrEqual(0);
    });

    it('below 1 it swings past once, a little, and arrives', () => {
        const { offset, low } = run(100, 0, 0.8, 1 / 60);
        expect(low).toBeLessThan(0);
        expect(low).toBeGreaterThan(-5);
        expect(Math.abs(offset)).toBeLessThan(0.01);
    });

    it.each([1, 0.8])('goes the same way whatever the frame rate (damping %s)', (damping) => {
        let fine: [number, number] = [100, 300];
        for (let i = 0; i < 6; i++) fine = stepSpring(fine[0], fine[1], 0.01, 0.4, damping);
        const coarse = stepSpring(100, 300, 0.06, 0.4, damping);
        expect(coarse[0]).toBeCloseTo(fine[0], 6);
        expect(coarse[1]).toBeCloseTo(fine[1], 6);
    });
});

describe('rubberBand', () => {
    it('follows the hand inside, and less and less outside', () => {
        expect(rubberBand(50, 0, 100)).toBe(50);
        const near = rubberBand(110, 0, 100) - 100;
        const far = rubberBand(400, 0, 100) - 100;
        expect(near).toBeGreaterThan(0);
        expect(near).toBeLessThan(10);
        expect(far).toBeLessThan(60);
        expect(rubberBand(-10, 0, 100)).toBeCloseTo(-near, 9);
    });
});

/** Frames that come when they are asked for, 60 a second or as many as said. */
function frames(perSecond = 60) {
    const waiting = new Map<number, (now: number) => void>();
    let id = 0;
    let now = performance.now();
    vi.stubGlobal('requestAnimationFrame', (call: (now: number) => void) => { waiting.set(++id, call); return id; });
    vi.stubGlobal('cancelAnimationFrame', (one: number) => waiting.delete(one));
    return (count: number) => {
        for (let i = 0; i < count; i++) {
            now += 1000 / perSecond;
            // As a browser does it: one that is called off before its turn in this frame does not run.
            for (const one of [...waiting.keys()]) {
                const call = waiting.get(one);
                waiting.delete(one);
                call?.(now);
            }
        }
        return waiting.size;
    };
}

describe('on a slow machine', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('a movement shows fewer pictures and takes no longer, and is still seen to begin', () => {
        const run = frames(3);
        const seen: number[] = [];
        new Spring(0, { response: 0.42, rest: 0.001, onFrame: (at) => seen.push(at) }).to(1);
        run(1);
        // The first picture took a third of a second to draw: it is no third of a second further.
        expect(seen[0]).toBeGreaterThan(0);
        expect(seen[0]).toBeLessThan(0.3);
        // At 60 frames a second it is there after 0.8 seconds.
        expect(run(4)).toBe(0);
        expect(seen.at(-1)).toBe(1);
    });

    it('what goes on by itself is told the time that has passed', () => {
        const run = frames(4);
        const told: number[] = [];
        everyFrame((seconds) => told.push(seconds) === 3);
        expect(run(5)).toBe(0);
        expect(told[0]).toBe(0.064);
        expect(told[1]).toBeCloseTo(0.25, 6);
        expect(told[2]).toBeCloseTo(0.25, 6);
    });
});

describe('Pose', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('begins where it is, goes to each new place with all its numbers, and stops there', () => {
        const run = frames();
        const drawn: number[][] = [];
        const pose = new Pose((at) => drawn.push([...at]));
        pose.to([10, 0]);
        expect(drawn).toEqual([[10, 0]]);
        pose.to([110, -50], { response: 0.2 });
        run(4);
        const [x, y] = drawn.at(-1)!;
        expect(x).toBeGreaterThan(10);
        expect(x).toBeLessThan(110);
        // They go together: each has as much of its way behind it as the other.
        expect((x! - 10) / 100).toBeCloseTo(y! / -50, 6);
        // Turned round on the way, and then at rest.
        pose.to([10, 0], { response: 0.2 });
        expect(run(120)).toBe(0);
        expect(drawn.at(-1)).toEqual([10, 0]);
    });

    it('follows a goal that is moved in every frame, before the pose has its turn', () => {
        const run = frames();
        const drawn: number[][] = [];
        const pose = new Pose((at) => drawn.push([...at]));
        let goal = 0;
        // The song's playhead: asked for first, so it comes first in each frame.
        requestAnimationFrame(function song() {
            if (goal < 120) requestAnimationFrame(song);
            pose.to([goal], { response: 0.12 });
            goal += 2;
        });
        run(60);
        // Two a frame, and never more than a few frames behind.
        expect(drawn.at(-1)![0]).toBeGreaterThan(105);
        expect(run(60)).toBe(0);
        expect(drawn.at(-1)).toEqual([120]);
    });

    it('is where the hand is, at once', () => {
        const run = frames();
        const drawn: number[][] = [];
        const pose = new Pose((at) => drawn.push([...at]));
        pose.to([0]);
        pose.to([100]);
        run(2);
        pose.jump([40]);
        expect(drawn.at(-1)).toEqual([40]);
        expect(run(1)).toBe(0);
    });
});

describe('oncePainted', () => {
    it('begins in the frame after the one in which the page was drawn, unless it is called off', () => {
        const run = frames();
        const begin = vi.fn();
        oncePainted(begin);
        run(1);
        expect(begin).not.toHaveBeenCalled();
        run(1);
        expect(begin).toHaveBeenCalledOnce();
        const never = vi.fn();
        const off = oncePainted(never);
        run(1);
        off();
        run(3);
        expect(never).not.toHaveBeenCalled();
    });
});
