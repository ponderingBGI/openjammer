import { registerTimelineFrameWriter } from './sharedAnimationFrame';

/**
 * Where the timeline's levels come from: something that hands every level it
 * knows, keyed by node or track (and `__master__` for the whole), each time
 * they change, until the function it returns is called.
 */
export type TimelineLevelSource = (deliver: (levels: ReadonlyMap<string, number>) => void) => () => void;

/** No meters: what the writers read before the core gives its own. */
const silence: TimelineLevelSource = () => () => {};

let source: TimelineLevelSource | null = null;
let levels = new Map<string, number>() as ReadonlyMap<string, number>;
let unsubscribeSignal: (() => void) | null = null;

type LevelWriter = (levels: ReadonlyMap<string, number>) => void;
const writers = new Set<LevelWriter>();

/**
 * How long the writers go on after the levels last changed: longer than a
 * meter holds its red (1.2 s). Then they rest. A page that is silent has
 * nothing to draw, and drawing the same levels in every frame kept it busy
 * for a fifth of the time.
 */
const RESTS_AFTER_MS = 1_500;
let restsAt = 0;
let stopFrames: (() => void) | null = null;

function paint(now: number): void {
    for (const write of [...writers]) write(levels);
    if (now > restsAt) rest();
}

function rest(): void {
    stopFrames?.();
    stopFrames = null;
}

function wake(): void {
    restsAt = performance.now() + RESTS_AFTER_MS;
    if (!stopFrames && writers.size) stopFrames = registerTimelineFrameWriter(paint);
}

function listen(): void {
    unsubscribeSignal = (source ?? silence)((next) => {
        levels = next;
        wake();
    });
}

/**
 * Take the levels from `next` from now on (the core's meters), or none again
 * with null. Writers registered already follow it at once.
 */
export function setTimelineLevelSource(next: TimelineLevelSource | null): void {
    if (next === source) return;
    source = next;
    if (!unsubscribeSignal) return;
    unsubscribeSignal();
    unsubscribeSignal = null;
    levels = new Map();
    listen();
    wake();
}

/** Give `write` the levels at once, and then in every frame while they change. */
export function registerTimelineLevelWriter(write: LevelWriter): () => void {
    writers.add(write);
    if (!unsubscribeSignal) listen();
    write(levels);
    wake();
    return () => {
        writers.delete(write);
        if (writers.size === 0) {
            rest();
            unsubscribeSignal?.();
            unsubscribeSignal = null;
            levels = new Map();
        }
    };
}
