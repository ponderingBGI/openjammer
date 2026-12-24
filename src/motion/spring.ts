/**
 * The one spring. Everything on screen that moves by itself moves on this, so
 * every part of the app answers a hand the same way: at once, from where it is,
 * with the speed it already has. A new target never restarts the motion.
 *
 * `response` is about how long it takes to get there, in seconds. `damping` 1
 * arrives without overshoot; below 1 it swings past once, which is for things
 * that were thrown and never for things that were only asked to open.
 */

interface SpringOptions {
    response?: number;
    damping?: number;
    /** How close, in the value's own unit, counts as arrived. */
    rest?: number;
    /** Draws it. A component, which has nothing to draw on yet, says it later (`drawnBy`). */
    onFrame?: (value: number) => void;
    onRest?: (value: number) => void;
}

/**
 * The longest a movement's first step takes, in seconds: what it cost to draw
 * its beginning is no part of the way. From then on it goes by the clock. On a
 * slow machine it shows fewer pictures and takes no longer; in slow motion a
 * clip one had left was still open seconds later.
 */
export const FIRST_STEP = 0.064;

export function prefersReducedMotion(): boolean {
    return typeof window !== 'undefined'
        && typeof window.matchMedia === 'function'
        && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** One step of the spring, solved exactly, so a slow frame never makes it unstable. */
export function stepSpring(offset: number, velocity: number, seconds: number, response: number, damping: number): [offset: number, velocity: number] {
    const omega = (2 * Math.PI) / response;
    if (damping >= 1) {
        const c = velocity + omega * offset;
        const decay = Math.exp(-omega * seconds);
        const next = (offset + c * seconds) * decay;
        return [next, c * decay - omega * next];
    }
    const damped = omega * Math.sqrt(1 - damping * damping);
    const pull = damping * omega;
    const decay = Math.exp(-pull * seconds);
    const cos = Math.cos(damped * seconds);
    const sin = Math.sin(damped * seconds);
    const c = (velocity + pull * offset) / damped;
    const next = decay * (offset * cos + c * sin);
    return [next, decay * ((c * damped - pull * offset) * cos - (offset * damped + pull * c) * sin)];
}

/** Past its limit a thing still follows the hand, less and less. */
export function rubberBand(value: number, low: number, high: number, give = 60): number {
    const over = value > high ? value - high : value < low ? value - low : 0;
    if (over === 0) return value;
    const pulled = give * (1 - 1 / (Math.abs(over) / give + 1));
    return (over > 0 ? high : low) + Math.sign(over) * pulled;
}

export class Spring {
    value: number;
    velocity = 0;
    private target: number;
    private frame: number | null = null;
    private last = 0;
    private longest = FIRST_STEP;
    private damping: number;
    private response: number;
    private readonly options: SpringOptions;
    private onFrame: (value: number) => void;

    constructor(value: number, options: SpringOptions = {}) {
        this.value = value;
        this.target = value;
        this.options = options;
        this.onFrame = options.onFrame ?? (() => {});
        this.damping = options.damping ?? 1;
        this.response = options.response ?? 0.4;
    }

    drawnBy(onFrame: (value: number) => void): void {
        this.onFrame = onFrame;
    }

    get moving(): boolean {
        return this.frame !== null;
    }

    /** Where it is heading. */
    get goal(): number {
        return this.target;
    }

    /** Head for `target` from here, keeping the speed it has or taking the hand's. */
    to(target: number, { velocity, damping, response }: { velocity?: number; damping?: number; response?: number } = {}): void {
        this.target = target;
        this.damping = damping ?? this.options.damping ?? 1;
        this.response = response ?? this.options.response ?? 0.4;
        if (velocity !== undefined) this.velocity = velocity;
        if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
            this.jump(target);
            this.options.onRest?.(target);
            return;
        }
        if (this.frame !== null) return;
        this.last = performance.now();
        this.longest = FIRST_STEP;
        this.frame = requestAnimationFrame(this.tick);
    }

    /** Be at `value` now: under a hand, or when nothing should move. */
    jump(value: number): void {
        this.stop();
        this.value = value;
        this.target = value;
        this.velocity = 0;
        this.onFrame(value);
    }

    stop(): void {
        if (this.frame !== null) cancelAnimationFrame(this.frame);
        this.frame = null;
    }

    private tick = (now: number): void => {
        const seconds = Math.min(this.longest, Math.max(0, now - this.last) / 1000);
        this.last = now;
        this.longest = Infinity;
        const [offset, velocity] = stepSpring(this.value - this.target, this.velocity, seconds, this.response, this.damping);
        const rest = this.options.rest ?? 0.3;
        if (Math.abs(offset) < rest && Math.abs(velocity) < rest * 20) {
            this.frame = null;
            this.value = this.target;
            this.velocity = 0;
            this.onFrame(this.value);
            this.options.onRest?.(this.value);
            return;
        }
        this.value = this.target + offset;
        this.velocity = velocity;
        this.frame = requestAnimationFrame(this.tick);
        this.onFrame(this.value);
    };
}

/**
 * Several numbers that move on the one spring together: the pose of a drawing.
 * Under a hand it is where the hand is (`jump`); otherwise it goes there (`to`).
 */
export class Pose {
    private at: number[] = [];
    private speed: number[] = [];
    private target: readonly number[] = [];
    private how = { response: 0.4, damping: 1, rest: 0.05 };
    private stopFrames: (() => void) | null = null;
    private readonly draw: (at: readonly number[]) => void;
    private readonly frames: typeof everyFrame;

    /** What moves with the sound and not with a hand brings its own `frames` (`live.ts`). */
    constructor(draw: (at: readonly number[]) => void, frames: typeof everyFrame = everyFrame) {
        this.draw = draw;
        this.frames = frames;
    }

    to(target: readonly number[], { response = 0.4, damping = 1, rest = 0.05 }: Pick<SpringOptions, 'response' | 'damping' | 'rest'> = {}): void {
        // The first pose is where it begins, not where it goes.
        if (this.at.length !== target.length || prefersReducedMotion() || typeof requestAnimationFrame !== 'function') return this.jump(target);
        this.target = target;
        this.how = { response, damping, rest };
        // What already moves only heads elsewhere: a goal that changes with every frame would never be reached from a new start.
        this.stopFrames ??= this.frames((seconds) => {
            const { response, damping, rest } = this.how;
            let moving = false;
            for (let i = 0; i < this.at.length; i++) {
                const [offset, speed] = stepSpring(this.at[i]! - this.target[i]!, this.speed[i]!, seconds, response, damping);
                this.at[i] = this.target[i]! + offset;
                this.speed[i] = speed;
                if (Math.abs(offset) > rest || Math.abs(speed) > rest * 20) moving = true;
            }
            if (moving) this.draw(this.at);
            else this.jump(this.target);
            return !moving;
        });
    }

    jump(target: readonly number[]): void {
        this.stop();
        this.target = target;
        this.at = [...target];
        this.speed = target.map(() => 0);
        this.draw(this.at);
    }

    /** Draw it as it is, for something else in the drawing that changed. A moving one is drawn anyway. */
    again(): void {
        if (!this.stopFrames && this.at.length) this.draw(this.at);
    }

    /** How far the furthest of its numbers has to go to be at `target`. */
    from(target: readonly number[]): number {
        return target.reduce((far, value, i) => Math.max(far, Math.abs(value - (this.at[i] ?? value))), 0);
    }

    stop(): void {
        this.stopFrames?.();
        this.stopFrames = null;
    }
}

/** Call `frame` with the seconds since the last one until it says it is done: for what swings or flows and heads nowhere. Returns how to stop it. */
export function everyFrame(frame: (seconds: number) => boolean): () => void {
    let last = performance.now();
    let longest = FIRST_STEP;
    let id = requestAnimationFrame(function next(now) {
        const seconds = Math.min(longest, Math.max(0, now - last) / 1000);
        last = now;
        longest = Infinity;
        const done = frame(seconds);
        if (!done) id = requestAnimationFrame(next);
    });
    return () => cancelAnimationFrame(id);
}

/**
 * Call `begin` once what was just put on the page is on the screen, for a movement whose
 * beginning is dear to draw: begun before, most of it would be over by its second picture.
 * Returns how to call it off.
 */
export function oncePainted(begin: () => void): () => void {
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
        begin();
        return () => {};
    }
    let id = requestAnimationFrame(() => { id = requestAnimationFrame(begin); });
    return () => cancelAnimationFrame(id);
}
