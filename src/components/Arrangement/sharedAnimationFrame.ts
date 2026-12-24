import { nextLive } from '../../motion/live';

type FrameWriter = (now: number) => void;

const writers = new Set<FrameWriter>();
let stop: (() => void) | null = null;

function paint(now: number): void {
    for (const writer of [...writers]) writer(now);
    stop = writers.size ? nextLive(paint) : null;
}

/** One surface clock for playhead, recording feedback, meters, and level beads. */
export function registerTimelineFrameWriter(writer: FrameWriter): () => void {
    writers.add(writer);
    writer(globalThis.performance?.now() ?? Date.now());
    stop ??= nextLive(paint);
    return () => {
        writers.delete(writer);
        if (writers.size) return;
        stop?.();
        stop = null;
    };
}

export function timelineFrameWriterCountForTests(): number { return writers.size; }
