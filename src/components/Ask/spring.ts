/**
 * Motion for the things an ask is made of: values pulled to where they should
 * be, which can be sent elsewhere at any moment and carry their speed along.
 */

/** Pull and drag. `calm` settles without passing its goal, `thrown` passes it and comes back. */
export const CALM = { pull: 420, drag: 38 };
export const THROWN = { pull: 260, drag: 17 };

export class Spring {
    speed = 0;
    value: number;
    goal: number;
    feel = CALM;
    constructor(value: number) {
        this.value = value;
        this.goal = value;
    }

    /** Go on by `seconds`. Says whether it has come to rest. */
    step(seconds: number): boolean {
        // Small steps, so that a slow frame does not make it jump.
        for (let left = Math.min(seconds, 0.064); left > 0; left -= 0.004) {
            const dt = Math.min(left, 0.004);
            this.speed += ((this.goal - this.value) * this.feel.pull - this.speed * this.feel.drag) * dt;
            this.value += this.speed * dt;
        }
        if (Math.abs(this.goal - this.value) > 0.2 || Math.abs(this.speed) > 2) return false;
        this.rest();
        return true;
    }

    rest(): void {
        this.value = this.goal;
        this.speed = 0;
    }
}

export const prefersStill = (): boolean => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Call `frame` with the seconds since the last one until it says it is done. Returns how to stop it. */
export function everyFrame(frame: (seconds: number) => boolean): () => void {
    let last = performance.now();
    let id = requestAnimationFrame(function next(now) {
        const done = frame((now - last) / 1000);
        last = now;
        if (!done) id = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(id);
}
