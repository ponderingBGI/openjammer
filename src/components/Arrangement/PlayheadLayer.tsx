import { useCallback, useRef, type RefObject } from 'react';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { usePlayheadTransform } from './usePlayheadTransform';

export function PlayheadLayer({ pxPerTick, scrollRef, pageWidth, height, within }: {
    pxPerTick: number;
    scrollRef: RefObject<HTMLDivElement | null>;
    /** How much of the field one sees, without the track headers. */
    pageWidth: number;
    height: number;
    /** The clip one is inside of: the view goes along in it, and does not leave it. */
    within?: { from: number; to: number };
}) {
    const ref = useRef<HTMLDivElement>(null);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    /** Where Stop goes back to, while the song plays somewhere else: a press in the timeline moves it. */
    const origin = useArrangementStore((state) => (state.isPlaying ? state.playOriginTick : null));
    const { from, to } = within ?? {};
    const follow = useCallback((tick: number) => {
        const { followPlayhead, viewports } = useEditingContextStore.getState();
        if (!followPlayhead) return;
        const x = tick * pxPerTick;
        // Where the view stands, as the store has it: asked of the scroller in every frame, it costs a layout.
        const left = viewports.arrangement.leftTick * pxPerTick;
        if (from !== undefined && to !== undefined) {
            const seen = x >= left && to * pxPerTick <= left + pageWidth;
            if (seen || tick < from || tick >= to) return;
        }
        // A loop whose end is in sight comes round before the view is at its edge.
        const { arrangement, loopOn } = useArrangementStore.getState();
        const loop = loopOn ? arrangement?.locations?.find(({ kind }) => kind === 'loop') : undefined;
        if (loop?.endTick !== undefined && x >= left && tick < loop.endTick && loop.endTick * pxPerTick <= left + pageWidth) return;
        const scroll = scrollRef.current;
        // A song that plays keeps some way in sight ahead of it. One that stands is where one pointed.
        if (scroll && (x < left || x > left + pageWidth * (isPlaying ? 0.85 : 1))) scroll.scrollLeft = Math.max(0, x - pageWidth / 6);
    }, [pxPerTick, scrollRef, pageWidth, from, to, isPlaying]);
    usePlayheadTransform(ref, pxPerTick, isPlaying, follow);
    /*
     * Rolling vs stopped is carried by COLOUR and WIDTH, never by blur: the New
     * DNA reserves glow for things carrying live audio, and a position marker is
     * not one (spec D15). 2px accent while the engine is sending frames, a quiet
     * 1.5px --t2 line when it is not — so a frozen playhead reads as stopped
     * rather than as a lie about where you are.
     *
     * This is the LINE only. Its 9px cap is `PlayheadCap`, inside the ruler's
     * own clipped viewport — see `.arrangement-playhead-cap`.
     */
    return <>
        {origin !== null && <div className="arrangement-origin" style={{ height, transform: `translate3d(${origin * pxPerTick}px,0,0)` }} aria-hidden="true" />}
        <div ref={ref} className={`arrangement-playhead${isPlaying ? ' is-rolling' : ''}`} style={{ height }} aria-hidden="true" />
    </>;
}

/**
 * The 9px cap, inside the ruler's VIEWPORT — not inside the ruler's content.
 *
 * The viewport already begins at the header edge and already clips, so the cap
 * keeps its place in the bars row and can never reach the 200px corner. Sitting
 * outside the content is what lets it counter-translate itself from the LIVE
 * scroll offset, in the same `onScroll` call that moves the line's pane: the
 * content's own `translateX` was React state committed a frame later, and while
 * the cap rode it a single wheel notch pulled the cap 150px off its own line
 * (W4-TBb §2). `offsetX` is that counter-translation, and it is the only reason
 * the cap is not simply a child of `.arrangement-ruler-content`.
 */
export function PlayheadCap({ pxPerTick, offsetX }: { pxPerTick: number; offsetX: () => number }) {
    const ref = useRef<HTMLDivElement>(null);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    usePlayheadTransform(ref, pxPerTick, isPlaying, undefined, offsetX);
    return <div ref={ref} className={`arrangement-playhead-cap${isPlaying ? ' is-rolling' : ''}`} aria-hidden="true" />;
}
