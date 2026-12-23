/**
 * The one spring. Everything on screen that moves by itself moves on this, so
 * every part of the app answers a hand the same way: at once, from where it is,
 * with the speed it already has. A new target never restarts the motion.
 *
 * `response` is about how long it takes to get there, in seconds. `damping` 1
 * arrives without overshoot; below 1 it swings past once, which is for things
 * that were thrown and never for things that were only asked to open.
 */

export interface SpringOptions {
    response?: number;
    damping?: number;
    /** How close, in the value's own unit, counts as arrived. */
    rest?: number;
    onFrame: (value: number) => void;
    onRest?: (value: number) => void;
}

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
    private damping: number;
    private readonly options: SpringOptions;

    constructor(value: number, options: SpringOptions) {
        this.value = value;
        this.target = value;
        this.options = options;
        this.damping = options.damping ?? 1;
    }

    get moving(): boolean {
        return this.frame !== null;
    }

    /** Where it is heading. */
    get goal(): number {
        return this.target;
    }

    /** Head for `target` from here, keeping the speed it has or taking the hand's. */
    to(target: number, { velocity, damping }: { velocity?: number; damping?: number } = {}): void {
        this.target = target;
        this.damping = damping ?? this.options.damping ?? 1;
        if (velocity !== undefined) this.velocity = velocity;
        if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
            this.jump(target);
            this.options.onRest?.(target);
            return;
        }
        if (this.frame !== null) return;
        this.last = performance.now();
        this.frame = requestAnimationFrame(this.tick);
    }

    /** Be at `value` now: under a hand, or when nothing should move. */
    jump(value: number): void {
        this.stop();
        this.value = value;
        this.target = value;
        this.velocity = 0;
        this.options.onFrame(value);
    }

    stop(): void {
        if (this.frame !== null) cancelAnimationFrame(this.frame);
        this.frame = null;
    }

    private tick = (now: number): void => {
        const seconds = Math.min(0.064, Math.max(0, now - this.last) / 1000);
        this.last = now;
        const [offset, velocity] = stepSpring(this.value - this.target, this.velocity, seconds, this.options.response ?? 0.4, this.damping);
        const rest = this.options.rest ?? 0.3;
        if (Math.abs(offset) < rest && Math.abs(velocity) < rest * 20) {
            this.frame = null;
            this.value = this.target;
            this.velocity = 0;
            this.options.onFrame(this.value);
            this.options.onRest?.(this.value);
            return;
        }
        this.value = this.target + offset;
        this.velocity = velocity;
        this.frame = requestAnimationFrame(this.tick);
        this.options.onFrame(this.value);
    };
}
