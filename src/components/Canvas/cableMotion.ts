/**
 * A cable as a rope: it hangs from its two sockets, swings when either moves,
 * and carries what its outputs said (`cableSignal.ts`). One animation frame
 * drives every cable that moves; one that hangs still costs nothing.
 *
 * The rope is its curve's two control points, each on a spring of its own: a
 * pull at one end is seen there first, and the two together swing as a rope
 * does. One that is laid around a card (`cableWays.ts`), or comes from there,
 * swings into its place point by point. With reduced motion a cable hangs still and only its weight and light
 * say what it carries. One that is out of sight hangs still too.
 *
 * Swinging, they have every frame; what travels in them keeps the pace of all
 * that moves with the sound (`motion/live.ts`). Those that move are drawn together
 * on one canvas (`liveCables.ts`). From so far that a wave is a hair wide
 * they say it with their weight and light only, a few times a second.
 */

import { cableAlong, cableHang, cablePath, cablePoint, sameWay, smoothPath, type CableHang, type CableLook, type CablePoint } from '@openjammer/oj-ui';
import { nextLive } from '../../motion/live';
import { FIRST_STEP, prefersReducedMotion, stepSpring } from '../../motion/spring';
import { useCanvasStore } from '../../store/canvasStore';
import { CableSignal, type CableFeed } from './cableSignal';

/** Seconds of one swing, and how soon it dies: it passes the middle about three times. */
const SWING = 0.62;
const DAMPING = 0.2;
/** How much of a socket's way the rope near it takes at once; the rest catches up. */
const GRIP = 0.55;
/** The furthest a rope lags behind, in canvas pixels. */
const FURTHEST = 90;
/** A socket measured this close to where it was has not moved. */
const STILL = 0.5;
/** Pixels of the screen between two points of a drawn wave, and the most points it has: the engine measures 64. */
const STEP = 5;
const MOST_POINTS = 110;
/** Seen smaller than this, a sound's wave is not drawn: it would swing out by less than four pixels of the screen. */
const WAVES_FROM = 0.25;
/** From there a cable's light goes in this many steps, this many milliseconds apart. */
const FAR_STEPS = 8;
const FAR_EVERY = 100;
/** Cables that come together fall into place up to this many; a song that opens brings hundreds, and they hang at once. */
const CROWD = 12;

/** One coordinate of a control point: how far it is from where it hangs, and how fast it moves. */
interface Swing { off: number; speed: number }

const swing = (): Swing => ({ off: 0, speed: 0 });
const AXES = ['x', 'y'] as const;

/** The points of a cable that is on its way to where it is laid: how far each still is from there. It dies sooner than a rope that hangs free. */
type Settling = { x: Swing; y: Swing }[];
const SETTLE = 0.45;
const SETTLE_DAMPING = 0.55;
/** At its sockets a cable is held. */
const held = (along: number) => Math.min(1, along * 8, (1 - along) * 8);

const moving = new Set<CableMotion>();
/** Every cable on screen, by when it came. */
const hanging = new Map<CableMotion, number>();
/** Calls off the frame that comes. */
let frame: (() => void) | null = null;
/** Whether it comes with the sound's pace: one that swings wants the very next. */
let paced = false;
let last = 0;
let longest = FIRST_STEP;
/** How many cables have come without half a second's pause between them, and when the last one did. */
let crowd = 0;
let lastCame = -Infinity;

const seconds = () => performance.now() / 1000;

function tick(): void {
    const now = seconds();
    const passed = Math.min(longest, Math.max(0, now - last));
    last = now;
    longest = Infinity;
    const calm = prefersReducedMotion();
    const zoom = useCanvasStore.getState().zoom;
    let swings = false;
    for (const cable of [...moving]) {
        if (!cable.step(now, passed, calm, zoom)) moving.delete(cable);
        swings ||= cable.swinging;
    }
    frame = null;
    if (moving.size) ask(swings, zoom);
}

/** Ask for the next frame. */
function ask(swings: boolean, zoom: number): void {
    if (frame && (!paced || !swings)) return;
    frame?.();
    paced = !swings;
    if (swings) {
        const id = requestAnimationFrame(tick);
        frame = () => cancelAnimationFrame(id);
    } else frame = nextLive(tick, zoom < WAVES_FROM ? FAR_EVERY : 0);
}

/** The cable that went last: the one that takes its place (let go by a hand and plugged in, or taken out by one) takes over its swing and what is in it. */
let letGo: { start: CablePoint; end: CablePoint; hang: CableHang; at: number; carried: ReadonlyMap<CableFeed, CableSignal> } | null = null;
const LET_GO_FOR = 0.8;

const close = (a: CablePoint, b: CablePoint, by: number) => Math.hypot(a.x - b.x, a.y - b.y) < by;

export class CableMotion {
    private start: CablePoint | null = null;
    private end: CablePoint | null = null;
    private way: readonly CablePoint[] | undefined;
    private rest: CableHang | null = null;
    private settling: Settling | null = null;
    private readonly swings = { a: { x: swing(), y: swing() }, b: { x: swing(), y: swing() } };
    private feeds: readonly CableFeed[] = [];
    private signals: CableSignal[] = [];
    private offs: Array<() => void> = [];
    /** Until its first frame a cable may still be told its real sockets: it only now came. */
    private came = false;
    private comesFrom: CableHang | null = null;
    private drawn: CableLook | null = null;
    private readonly draw: (look: CableLook, moves: boolean) => void;
    /** It swings, or is on its way to where it is laid. */
    swinging = false;

    /** `draw` is told whether more is to come soon. */
    constructor(draw: (look: CableLook, moves: boolean) => void) {
        this.draw = draw;
    }

    /** Hang between these two sockets, or lie this way between them. Out of sight nobody sees it swing, so it does not. */
    to(start: CablePoint, end: CablePoint, inSight = true, way?: readonly CablePoint[]): void {
        const [from, until] = [this.start, this.end];
        if (from && until && close(from, start, 1e-6) && close(until, end, 1e-6) && sameWay(this.way, way)) return;
        const before = this.rest;
        const was = before && (before.along || way?.length || this.settling) && this.came ? cableAlong(from!, until!, this.hang()) : null;
        this.start = start;
        this.end = end;
        this.way = way;
        this.rest = cableHang(start, end, way);
        this.drawn = null;
        const calm = prefersReducedMotion();
        const swings = inSight && !calm;
        if (!swings) this.calm();
        if (!from || !until || !this.came) {
            if (swings) this.arrive(start, end);
            hanging.set(this, seconds());
        } else if (swings && was) {
            this.settle(was);
        } else if (swings && before && !(close(from, start, STILL) && close(until, end, STILL))) {
            const after = this.rest;
            for (const point of ['a', 'b'] as const) {
                for (const axis of AXES) this.push(this.swings[point][axis], (before[point][axis] - after[point][axis]) * (1 - GRIP));
            }
        }
        // Now, not on the next frame: a cable never leaves its socket.
        this.show(seconds(), calm, useCanvasStore.getState().zoom, this.loose);
        // Nobody sees it, and nothing is in it: it needs no frame of its own.
        if (!inSight && !this.signals.length) this.came = true;
        else this.wake(true);
    }

    /** Follow these outputs, and no others. */
    follow(feeds: readonly CableFeed[]): void {
        if (feeds.length === this.feeds.length && feeds.every((feed, i) => feed === this.feeds[i])) return;
        for (const off of this.offs) off();
        this.feeds = feeds;
        const gone = letGo && seconds() - letGo.at < LET_GO_FOR ? letGo.carried : null;
        this.signals = feeds.map((feed) => gone?.get(feed) ?? new CableSignal());
        this.offs = feeds.map((feed, i) => feed.subscribe((reading) => {
            this.signals[i]!.hear(reading, seconds());
            this.wake();
        }));
        this.wake();
    }

    /** It is gone from the screen. */
    leave(): void {
        for (const off of this.offs) off();
        moving.delete(this);
        hanging.delete(this);
        if (this.start && this.end) letGo = { start: this.start, end: this.end, hang: this.hang(), at: seconds(), carried: new Map(this.feeds.map((feed, i) => [feed, this.signals[i]!])) };
    }

    /** One frame. Whether there is more to come. */
    step(now: number, passed: number, calm: boolean, zoom: number): boolean {
        this.came = true;
        let still = true;
        for (const point of [this.swings.a, this.swings.b]) {
            for (const axis of AXES) {
                const at = point[axis];
                [at.off, at.speed] = stepSpring(at.off, at.speed, passed, SWING, DAMPING);
                if (Math.abs(at.off) < 0.15 && Math.abs(at.speed) < 3) at.off = at.speed = 0;
                else still = false;
            }
        }
        if (this.settling) {
            let there = true;
            for (const point of this.settling) {
                for (const axis of AXES) {
                    const at = point[axis];
                    [at.off, at.speed] = stepSpring(at.off, at.speed, passed, SETTLE, SETTLE_DAMPING);
                    if (Math.abs(at.off) >= 0.15 || Math.abs(at.speed) >= 3) there = false;
                }
            }
            if (there) this.settling = null;
            else still = false;
        }
        this.swinging = !still;
        for (const signal of this.signals) if (!signal.settle(now)) still = false;
        this.show(now, calm, zoom, !still);
        return !still;
    }

    /** Whether it is anywhere but where it hangs. */
    private get loose(): boolean {
        return this.settling !== null || [this.swings.a, this.swings.b].some((point) => AXES.some((axis) => point[axis].off !== 0));
    }

    private wake(swings = false): void {
        moving.add(this);
        if (!frame) {
            last = seconds();
            longest = FIRST_STEP;
        }
        ask(swings, useCanvasStore.getState().zoom);
    }

    /** From how it `was` to where it lies now, with the speed it has. */
    private settle(was: readonly CablePoint[]): void {
        const now = cableAlong(this.start!, this.end!, this.rest!);
        const speeds = this.settling;
        for (const point of [this.swings.a, this.swings.b]) for (const axis of AXES) point[axis] = swing();
        this.settling = now.map((point, i) => {
            const by = held(i / (now.length - 1));
            return { x: { off: (was[i]!.x - point.x) * by, speed: speeds?.[i]!.x.speed ?? 0 }, y: { off: (was[i]!.y - point.y) * by, speed: speeds?.[i]!.y.speed ?? 0 } };
        });
    }

    private calm(): void {
        this.settling = null;
        for (const point of [this.swings.a, this.swings.b]) for (const axis of AXES) point[axis] = swing();
    }

    private push(at: Swing, by: number): void {
        at.off = Math.max(-FURTHEST, Math.min(FURTHEST, at.off + by));
    }

    /** A cable that takes another's place goes on swinging; one that comes to others that hang here falls into place. */
    private arrive(start: CablePoint, end: CablePoint): void {
        const now = seconds();
        // Told its sockets again before its first frame, it is not another one.
        if (!hanging.has(this)) {
            crowd = now - lastCame > 0.5 ? 1 : crowd + 1;
            lastCame = now;
        }
        const hand = letGo && now - letGo.at < LET_GO_FOR ? letGo : null;
        const turned = hand !== null && !close(hand.start, start, 8) && close(hand.start, end, 8);
        if (hand && (turned || close(hand.start, start, 8))) {
            this.comesFrom = turned ? { a: hand.hang.b, b: hand.hang.a } : hand.hang;
            letGo = null;
        } else if (!this.comesFrom && crowd <= CROWD && [...hanging.values()].some((since) => now - since > 0.5)) {
            const third = (axis: 'x' | 'y', part: number) => start[axis] + (end[axis] - start[axis]) * part;
            this.comesFrom = { a: { x: third('x', 1 / 3), y: third('y', 1 / 3) }, b: { x: third('x', 2 / 3), y: third('y', 2 / 3) } };
        }
        if (!this.comesFrom) return;
        const rest = this.rest!;
        if (rest.along) {
            this.settle(cableAlong(start, end, this.comesFrom));
            return;
        }
        for (const point of ['a', 'b'] as const) {
            for (const axis of AXES) {
                this.swings[point][axis] = swing();
                this.push(this.swings[point][axis], this.comesFrom[point][axis] - rest[point][axis]);
            }
        }
    }

    private hang(): CableHang {
        const rest = this.rest!;
        const { settling } = this;
        if (settling) return { a: rest.a, b: rest.b, along: (rest.along ?? cableAlong(this.start!, this.end!, rest)).map(({ x, y }, i) => ({ x: x + settling[i]!.x.off, y: y + settling[i]!.y.off })) };
        if (rest.along) return rest;
        const { a, b } = this.swings;
        return { a: { x: rest.a.x + a.x.off, y: rest.a.y + a.y.off }, b: { x: rest.b.x + b.x.off, y: rest.b.y + b.y.off } };
    }

    private show(now: number, calm: boolean, zoom: number, moves: boolean): void {
        const { start, end } = this;
        if (!start || !end) return;
        const hang = this.hang();
        const line = cablePath(start, end, hang);
        const far = zoom < WAVES_FROM;
        const level = Math.max(0, ...this.signals.map((of) => (calm ? of.steadyLevel(now) : of.level(now))));
        const signal = far ? Math.ceil(level * FAR_STEPS) / FAR_STEPS : level;
        const out = calm || far ? [] : this.signals.filter((of) => of.out);
        const wire = out.length ? wavePath(start, end, hang, out, now, zoom) : line;
        const { drawn } = this;
        if (drawn && drawn.line === line && drawn.wire === wire && drawn.signal === signal) return;
        this.drawn = { line, wire, signal, hang, middle: cablePoint(start, end, hang, 0.5) };
        this.draw(this.drawn, moves);
    }
}

/** The cable's line with what travels in it: it stays in both sockets, and swings out between them. */
function wavePath(start: CablePoint, end: CablePoint, hang: CableHang, signals: readonly CableSignal[], now: number, zoom: number): string {
    const length = longOf(start, end, hang);
    if (length * zoom < STEP * 4) return cablePath(start, end, hang);
    const points = Math.min(MOST_POINTS, Math.ceil((length * Math.min(1, zoom)) / STEP));
    const near = Math.min(0.5, 28 / length);
    const line = [start];
    for (let i = 1; i < points; i++) {
        const along = i / points;
        const at = cablePoint(start, end, hang, along);
        const free = Math.sin((Math.min(1, along / near, (1 - along) / near) * Math.PI) / 2);
        let off = 0;
        for (const signal of signals) off += signal.offset(along, length, now);
        // The normal points down on a cable that runs to the right; on one that runs back it is turned, so up stays up.
        off *= free * (at.ny < 0 ? -1 : 1);
        line.push({ x: at.x + at.nx * off, y: at.y + at.ny * off });
    }
    return smoothPath([...line, end]);
}

/** Nearly how long a cable is. */
function longOf(start: CablePoint, end: CablePoint, { a, b, along }: CableHang): number {
    const far = (from: CablePoint, to: CablePoint) => Math.hypot(to.x - from.x, to.y - from.y);
    if (along) return along.reduce((sum, point, i) => (i ? sum + far(along[i - 1]!, point) : 0), 0);
    return (far(start, end) + far(start, a) + far(a, b) + far(b, end)) / 2;
}
