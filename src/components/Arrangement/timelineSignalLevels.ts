import { getExecutor } from '../../audio/executor';
import { registerTimelineFrameWriter } from './sharedAnimationFrame';

/**
 * Where the timeline's levels come from: something that hands every level it
 * knows, keyed by node or track (and `__master__` for the whole), each time
 * they change, until the function it returns is called.
 */
export type TimelineLevelSource = (deliver: (levels: ReadonlyMap<string, number>) => void) => () => void;

/** The old engine's per-node meters. */
const executorLevels: TimelineLevelSource = (deliver) => getExecutor().subscribeSignalLevels(deliver);

let source: TimelineLevelSource | null = null;
let levels = new Map<string, number>() as ReadonlyMap<string, number>;
let unsubscribeSignal: (() => void) | null = null;
let users = 0;

function listen(): void {
    unsubscribeSignal = (source ?? executorLevels)((next) => { levels = next; });
}

/**
 * Take the levels from `next` from now on (the core's meters), or from the old
 * engine again with null. Writers registered already follow it at once.
 */
export function setTimelineLevelSource(next: TimelineLevelSource | null): void {
    if (next === source) return;
    source = next;
    if (!unsubscribeSignal) return;
    unsubscribeSignal();
    unsubscribeSignal = null;
    levels = new Map();
    listen();
}

export function registerTimelineLevelWriter(write: (levels: ReadonlyMap<string, number>) => void): () => void {
    users += 1;
    if (!unsubscribeSignal) listen();
    const unregisterFrame = registerTimelineFrameWriter(() => write(levels));
    return () => {
        unregisterFrame();
        users -= 1;
        if (users === 0) {
            unsubscribeSignal?.();
            unsubscribeSignal = null;
            levels = new Map();
        }
    };
}
