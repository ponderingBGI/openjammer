import { useEffect, useRef, type RefObject } from 'react';
import { movePitches } from './geometry';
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

/** Up and down, the wheel moves the pitches one sees. Sideways and with a key held it is the timeline's. */
export function wheelPitches(event: WheelEvent, pitches: PitchRange, row: number): void {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    event.preventDefault();
    event.stopPropagation();
    const px = event.deltaY * (event.deltaMode === 1 ? 16 : 1);
    useTrackLaneViewStore.getState().lookInside({ pitches: movePitches(pitches, -px / row) });
}
