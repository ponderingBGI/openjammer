import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { timelineFrameWriterCountForTests } from '../sharedAnimationFrame';
import { registerTimelineLevelWriter, setTimelineLevelSource } from '../timelineSignalLevels';

describe('the timeline levels', () => {
    let deliver: (levels: ReadonlyMap<string, number>) => void = () => undefined;

    beforeEach(() => {
        vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date', 'setTimeout', 'clearTimeout'] });
        setTimelineLevelSource((give) => {
            deliver = give;
            give(new Map([['a', 0]]));
            return () => undefined;
        });
    });
    afterEach(() => {
        setTimelineLevelSource(null);
        vi.useRealTimers();
    });

    it('rest once the levels stand still, and wake with the next change', () => {
        const seen: number[] = [];
        const off = registerTimelineLevelWriter((levels) => { seen.push(levels.get('a') ?? -1); });
        expect(seen.at(-1)).toBe(0);
        expect(timelineFrameWriterCountForTests()).toBe(1);

        // Long enough for a meter that holds its red for 1.2 s to let go of it.
        vi.advanceTimersByTime(1_300);
        expect(timelineFrameWriterCountForTests()).toBe(1);
        vi.advanceTimersByTime(700);
        expect(timelineFrameWriterCountForTests()).toBe(0);
        const rested = seen.length;
        vi.advanceTimersByTime(5_000);
        expect(seen).toHaveLength(rested);

        // The change is drawn at once, not a frame later.
        deliver(new Map([['a', 0.5]]));
        expect(seen.at(-1)).toBe(0.5);
        expect(timelineFrameWriterCountForTests()).toBe(1);

        off();
        expect(timelineFrameWriterCountForTests()).toBe(0);
    });

    it('a writer that comes while they rest gets what is there', () => {
        const off = registerTimelineLevelWriter(() => undefined);
        deliver(new Map([['a', 0.25]]));
        vi.advanceTimersByTime(3_000);
        const seen = vi.fn();
        const offLate = registerTimelineLevelWriter((levels) => { seen(levels.get('a')); });
        expect(seen).toHaveBeenCalledWith(0.25);
        offLate();
        off();
    });
});
