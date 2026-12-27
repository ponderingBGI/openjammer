/**
 * Which stretch of time the timeline shows. The viewport in
 * `editingContextStore` is the one truth: a scroll writes it, a zoom writes it,
 * and before the next paint the scroller is put where it says. So the clips,
 * the ruler and the playhead can never be drawn for two different places.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Spring } from '../../motion/spring';
import { useEditingContextStore, zoomAroundPointer } from '../../store/editingContextStore';
import { registerScrollWriter, writeScrollTransforms, type ScrollPlace } from './usePlayheadTransform';
import { STRETCH_PX } from './geometry';
import { onPinch } from './pinch';
import { useShallow } from 'zustand/react/shallow';

export interface TimeView {
    leftTick: number;
    pxPerTick: number;
}

/**
 * On the way from one stretch of time to another: the scale changes evenly to
 * the eye, round the one place both have at the same spot on screen.
 */
export function betweenViews(from: TimeView, to: TimeView, at: number): TimeView {
    const pxPerTick = Math.exp(Math.log(from.pxPerTick) + (Math.log(to.pxPerTick) - Math.log(from.pxPerTick)) * at);
    const span = 1 / to.pxPerTick - 1 / from.pxPerTick;
    const along = Math.abs(span * from.pxPerTick) < 1e-3 ? at : (1 / pxPerTick - 1 / from.pxPerTick) / span;
    return { pxPerTick, leftTick: Math.max(0, from.leftTick + (to.leftTick - from.leftTick) * along) };
}

/** What goes along with a glide, from 0 to 1 with it. */
export interface GoesAlong {
    /** Where the lanes are scrolled to when it is there. */
    top: number;
    draw: (at: number) => void;
}

/**
 * Up and down the browser scrolls what is there, and nothing is rendered for it: the
 * lanes are for a stretch of so many pixels, with more of them around it than can be
 * seen (`ArrangementSurface.tsx`), and other ones only when it is left.
 */
export const LANES_STEP = 160;

const viewNow = (): TimeView => {
    const { leftTick, pxPerTick } = useEditingContextStore.getState().viewports.arrangement;
    return { leftTick, pxPerTick };
};
const showView = (view: TimeView & { yOrigin?: number }): void => useEditingContextStore.getState().setViewport('arrangement', view);

export function useTimelineView({ headerWidth, rulerHeight, ticksPerBar, exact }: {
    headerWidth: number;
    rulerHeight: number;
    ticksPerBar: number;
    /** What is rendered is just what is seen, for a clip that is open; else it is for up to `STRETCH_PX` more. */
    exact: boolean;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const originRef = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 1000, height: 600 });
    /** Something takes the lanes up or down, and is to be followed exactly. */
    const [led] = useState(() => ({ lanes: false }));
    /** Where the scroller is, as it was read or written last: read among other writes it makes the browser lay the page out again. */
    const [place] = useState<ScrollPlace>(() => ({ left: 0, top: 0 }));
    // Along, as up and down: what a hand scrolled to is there. Only one that is led, or an open clip, is followed exactly.
    const { ahead, left, pxPerTick, top, ledTo } = useEditingContextStore(useShallow(({ viewports: { arrangement: { leftTick, pxPerTick, yOrigin } } }) => ({
        ahead: Math.abs(leftTick * pxPerTick - place.left) < 1 ? null : leftTick,
        left: exact ? leftTick * pxPerTick : Math.floor(Math.max(0, leftTick * pxPerTick) / STRETCH_PX) * STRETCH_PX,
        pxPerTick, top: Math.floor(Math.max(0, yOrigin) / LANES_STEP) * LANES_STEP, ledTo: led.lanes ? yOrigin : null,
    })));
    const frame = useRef<number | null>(null);
    const fade = useRef<number | null>(null);
    const zoom = useRef<{ pointer: number; factor: number; pan: number } | null>(null);
    const glide = useRef<{ spring: Spring; to: TimeView; along?: GoesAlong } | null>(null);
    /** The glide put the lanes up or down: the scroller goes there before the next paint. Else it leads itself. */
    const lifted = useRef(false);
    const before = useRef<TimeView | null>(null);

    /*
     * What floats over the field holds its things in the timeline's own
     * coordinates and is moved against the live scroll, inside the scroll event:
     * a React render later would draw the playhead a frame away from the clips.
     */
    const writeOrigin = useCallback(() => {
        if (originRef.current) originRef.current.style.transform = `translate3d(${-headerWidth - place.left}px,${-rulerHeight - place.top}px,0)`;
    }, [headerWidth, rulerHeight, place]);
    useLayoutEffect(() => {
        writeOrigin();
        return registerScrollWriter(writeOrigin);
    }, [writeOrigin]);

    useLayoutEffect(() => {
        const scroll = scrollRef.current;
        if (!scroll) return;
        const want = (ahead ?? 0) * pxPerTick;
        if (ahead !== null && Math.abs(place.left - want) >= 1) scroll.scrollLeft = place.left = want;
        if (lifted.current) scroll.scrollTop = place.top = useEditingContextStore.getState().viewports.arrangement.yOrigin;
        lifted.current = false;
        writeScrollTransforms(place);
    }, [place, ahead, pxPerTick, ledTo]);

    useEffect(() => {
        const element = scrollRef.current;
        if (!element) return;
        // Closed, it has no size: it opens as large as it was.
        const measure = () => { if (element.clientWidth) setSize({ width: element.clientWidth, height: element.clientHeight }); };
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);

    /** Once a frame, however many events there were. */
    const schedule = useCallback(() => {
        if (frame.current !== null) return;
        frame.current = requestAnimationFrame(() => {
            frame.current = null;
            const scroll = scrollRef.current;
            if (!scroll) return;
            const context = useEditingContextStore.getState();
            const asked = zoom.current;
            zoom.current = null;
            if (asked) {
                context.zoomAt('arrangement', asked.pointer, asked.factor, ticksPerBar);
                const next = viewNow();
                if (asked.pan) showView({ ...next, leftTick: Math.max(0, next.leftTick - asked.pan / next.pxPerTick) });
                return;
            }
            led.lanes = false;
            place.left = scroll.scrollLeft;
            place.top = scroll.scrollTop;
            const { leftTick: left, pxPerTick: scale } = viewNow();
            // The scroller stands on whole pixels; a place it only rounded is not a new one.
            const moved = Math.abs(scroll.scrollLeft - left * scale) >= 1;
            context.setViewport('arrangement', { ...(moved ? { leftTick: scroll.scrollLeft / scale } : {}), yOrigin: scroll.scrollTop });
        });
    }, [ticksPerBar, led, place]);

    /** Under a hand the view stays where it is; what went along is there at once. */
    const stopGlide = useCallback(() => {
        const { spring, along } = glide.current ?? {};
        glide.current = null;
        spring?.stop();
        along?.draw(1);
    }, []);

    /** Closer (`factor` above 1) or further round `pointer` px of the field, which the hand has moved along by `pan` px. */
    const zoomBy = useCallback((pointer: number, factor: number, pan = 0) => {
        stopGlide();
        before.current = null;
        const waiting = zoom.current;
        zoom.current = waiting
            ? { pointer: waiting.pointer, factor: waiting.factor * factor, pan: waiting.pan + pan }
            : { pointer: Math.max(0, pointer - pan), factor, pan };
        schedule();
    }, [schedule, stopGlide]);

    /** Go to a stretch of time, seen going there. One with something along takes over from another like it, without a jump. */
    const glideTo = useCallback((to: TimeView, along?: GoesAlong) => {
        if (along) glide.current?.spring.stop();
        else stopGlide();
        before.current = null;
        const from = viewNow();
        const top = useEditingContextStore.getState().viewports.arrangement.yOrigin;
        const spring = new Spring(0, {
            response: along ? 0.42 : 0.34,
            rest: 0.001,
            onFrame: (at) => {
                if (along) led.lanes = true;
                showView({ ...betweenViews(from, to, at), ...(along && { yOrigin: top + (along.top - top) * at }) });
                lifted.current = along !== undefined;
                along?.draw(at);
            },
            onRest: () => { glide.current = null; },
        });
        glide.current = { spring, to, along };
        spring.to(1);
    }, [stopGlide, led]);

    /** Be there with the hand that pulls the view along. */
    const showNow = useCallback((to: TimeView) => {
        stopGlide();
        before.current = null;
        showView(to);
    }, [stopGlide]);

    const field = Math.max(1, size.width - headerWidth);

    /** One step closer or further round the playhead, or round the middle when it is out of sight. Quick steps add up. */
    const zoomStep = useCallback((playhead: number, factor: number) => {
        const from = glide.current?.to ?? viewNow();
        const at = (playhead - from.leftTick) * from.pxPerTick;
        glideTo(zoomAroundPointer(from, at >= 0 && at <= field ? at : field / 2, factor, ticksPerBar));
    }, [field, glideTo, ticksPerBar]);

    /** All of `ticks` (a short song still has a few bars round it), and back to where the view was. */
    const fit = useCallback((ticks: number) => {
        const back = before.current;
        if (back) return glideTo(back);
        const from = viewNow();
        glideTo({ leftTick: 0, pxPerTick: Math.max(4 / ticksPerBar, (field * 0.95) / Math.max(4 * ticksPerBar, ticks)) });
        before.current = from;
    }, [field, glideTo, ticksPerBar]);

    useEffect(() => {
        const element = scrollRef.current;
        if (!element) return;
        const wheel = (event: WheelEvent) => {
            // The hand looks elsewhere: the view stays with it until Play or the ruler.
            useEditingContextStore.setState({ followPlayhead: false });
            stopGlide();
            before.current = null;
            if (!(event.ctrlKey || event.metaKey)) return;
            event.preventDefault();
            zoomBy(event.clientX - element.getBoundingClientRect().left - headerWidth, Math.exp(-event.deltaY * 0.002));
        };
        element.addEventListener('wheel', wheel, { passive: false });
        const stop = onPinch(element, (factor, at, moved) => {
            useEditingContextStore.setState({ followPlayhead: false });
            element.scrollTop -= moved.y;
            zoomBy(at.x - element.getBoundingClientRect().left - headerWidth, factor, moved.x);
        });
        return () => {
            element.removeEventListener('wheel', wheel);
            stop();
        };
    }, [headerWidth, stopGlide, zoomBy]);

    const onScroll = useCallback((event: React.UIEvent<HTMLElement>) => {
        const target = event.currentTarget;
        place.left = target.scrollLeft;
        place.top = target.scrollTop;
        writeScrollTransforms(place);
        target.classList.add('is-scrolling');
        if (fade.current !== null) window.clearTimeout(fade.current);
        fade.current = window.setTimeout(() => target.classList.remove('is-scrolling'), 200);
        schedule();
    }, [schedule, place]);

    useEffect(() => () => {
        stopGlide();
        if (fade.current !== null) window.clearTimeout(fade.current);
        if (frame.current !== null) cancelAnimationFrame(frame.current);
        frame.current = null;
    }, [stopGlide]);

    /** When none of these stretches of time is in sight, go to the nearest one of them, as close as the view is. */
    const bringIntoSight = useCallback((spans: ReadonlyArray<readonly [from: number, to: number]>) => {
        if (glide.current?.along) return;
        const { leftTick: left, pxPerTick: scale } = glide.current?.to ?? viewNow();
        const width = field / scale;
        const away = ([from, to]: readonly [number, number]) => Math.max(from - (left + width), left - to);
        const [nearest] = [...spans].sort((one, other) => away(one) - away(other));
        if (!nearest || away(nearest) < 0) return;
        const [from, to] = nearest;
        glideTo({ leftTick: Math.max(0, to - from < width ? (from + to - width) / 2 : from - width / 10), pxPerTick: scale });
    }, [field, glideTo]);

    /** When either end of a stretch of time is out of sight, go as far away as it takes to see all of it. */
    const seeAll = useCallback((from: number, to: number) => {
        const { leftTick: left, pxPerTick: scale } = glide.current?.to ?? viewNow();
        if (from >= left && (to - left) * scale <= field) return;
        const start = Math.min(left, from);
        glideTo({ leftTick: start, pxPerTick: Math.min(scale, (field * 0.95) / (to - start)) });
    }, [field, glideTo]);

    const view = useMemo(() => ({ ...size, left, top }), [size, left, top]);
    return { scrollRef, place, originRef, view, field, onScroll, zoomBy, zoomStep, glideTo, showNow, fit, seeAll, bringIntoSight };
}
