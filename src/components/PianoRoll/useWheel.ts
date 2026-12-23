import { useEffect, useRef, type RefObject } from 'react';
import { movePitches, scalePitches } from './geometry';
import { useTrackLaneViewStore, type PitchRange } from '../../store/trackLaneViewStore';

/** The wheel over an element, before the page scrolls with it. */
export function useWheel(ref: RefObject<HTMLElement | null>, on: (event: WheelEvent) => void): void {
    const latest = useRef(on);
    useEffect(() => { latest.current = on; });
    useEffect(() => {
        const element = ref.current;
        if (!element) return;
        const wheel = (event: WheelEvent) => latest.current(event);
        element.addEventListener('wheel', wheel, { passive: false });
        return () => element.removeEventListener('wheel', wheel);
    }, [ref]);
}

/**
 * Up and down, the wheel moves the pitches one sees; with Ctrl and Shift it
 * makes their rows taller, round the hand. Sideways and with another key held it
 * is the timeline's.
 */
export function wheelPitches(event: WheelEvent, { pitches, row, top, drums }: { pitches: PitchRange; row: number; top: number; drums: boolean }): void {
    const taller = (event.ctrlKey || event.metaKey) && event.shiftKey;
    if (!taller && (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY))) return;
    event.preventDefault();
    event.stopPropagation();
    // With Shift some systems turn the wheel sideways.
    const px = (event.deltaY || event.deltaX) * (event.deltaMode === 1 ? 16 : 1);
    const next = taller
        ? scalePitches(pitches, Math.exp(-px / 400), pitches.hi + 1 - (event.clientY - top) / row, row * (pitches.hi - pitches.lo + 1), drums)
        : movePitches(pitches, -px / row);
    useTrackLaneViewStore.getState().lookInside({ pitches: next });
}
