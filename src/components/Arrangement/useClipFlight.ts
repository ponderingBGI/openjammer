/**
 * Into a clip and out again. The stretch of time and the lane's height move on
 * one spring, so the clip's picture grows under the hand into the notes
 * themselves. Out, the view is back where one came from.
 */

import { useEffect, useRef } from 'react';
import type { Arrangement } from '../../song/types';
import { editPoint } from '../../song/editingActions';
import { pointBack } from '../../song/pointed';
import { timebase } from '../../song/time';
import { gestureOver, useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useTrackLaneViewStore, type InsideClip, type OpenLaneClip } from '../../store/trackLaneViewStore';
import { INSIDE_SIZE, useUiViewStore } from '../../store/uiViewStore';
import { clipTimeView } from '../PianoRoll/geometry';
import type { GoesAlong, TimeView } from './useTimelineView';

/** What stays in sight above the open lane: the track before it. */
export const ABOVE_OPEN = 56;

export function useClipFlight({ arrangement, topOf, field, glideTo }: {
    arrangement: Arrangement | null;
    /** Where a track's lane begins while no lane is open. */
    topOf: (trackId: string) => number;
    /** The field's width. */
    field: number;
    glideTo: (to: TimeView, along?: GoesAlong) => void;
}): void {
    const inside = useTrackLaneViewStore((state) => state.inside);
    const here = useRef<InsideClip | null>(null);
    const home = useRef<(TimeView & { top: number }) | null>(null);
    const live = useRef({ arrangement, topOf, field, glideTo });
    useEffect(() => { live.current = { arrangement, topOf, field, glideTo }; });

    const clip = inside && arrangement?.tracks.find((track) => (track.id ?? track.ref) === inside.trackId)?.clips.find((item) => item.id === inside.clipId);
    const gone = inside !== null && (!clip || arrangement?.sources?.[clip.sourceId]?.kind !== 'midi');
    // Grown while one writes in it, the clip is in sight again as a whole.
    const end = clip ? clip.startTick + clip.lengthTick : 0;
    const was = useRef({ clipId: inside?.clipId, end });
    useEffect(() => {
        const before = was.current;
        was.current = { clipId: inside?.clipId, end };
        if (!inside || !clip || before.clipId !== inside.clipId || end <= before.end || !before.end) return;
        const show = () => {
            const { arrangement: song, field: width, glideTo: fly } = live.current;
            const { leftTick, pxPerTick } = useEditingContextStore.getState().viewports.arrangement;
            if (!song || (end - leftTick) * pxPerTick <= width || useTrackLaneViewStore.getState().inside !== inside) return;
            fly(clipTimeView(clip, { leftTick, pxPerTick: 0 }, { field: width, ...timebase(song), atTick: end }));
        };
        void gestureOver().then(show);
    }, [inside, clip, end]);
    useEffect(() => { if (gone) useTrackLaneViewStore.getState().leaveClip(); }, [gone]);

    useEffect(() => {
        const from = here.current;
        if (from?.clipId === inside?.clipId) return;
        here.current = inside;
        const { arrangement: song, topOf: laneTop, field: width, glideTo: fly } = live.current;
        const editing = useEditingContextStore.getState();
        const { leftTick, pxPerTick, yOrigin } = editing.viewports.arrangement;
        const open = useTrackLaneViewStore.getState().openLanes;
        const draw = (at: number) => useTrackLaneViewStore.setState(({ openLanes: now }) => {
            const lanes: Record<string, OpenLaneClip> = {};
            for (const [trackId, lane] of Object.entries(open)) if (at < 1) lanes[trackId] = { ...lane, ...now[trackId], at: lane.at * (1 - at) };
            if (inside) {
                const { trackId, clipId } = inside;
                const was = open[trackId]?.at ?? 0;
                lanes[trackId] = { ...(now[trackId]?.clipId === clipId && now[trackId]), clipId, at: was + (1 - was) * at };
            }
            return { openLanes: lanes };
        });

        if (inside) {
            const entered = song?.tracks.flatMap((track) => track.clips).find((item) => item.id === inside.clipId);
            if (!song || !entered) return;
            home.current ??= { leftTick, pxPerTick, top: yOrigin };
            useUiViewStore.getState().askForRoom(INSIDE_SIZE);
            editing.clearSelection('arrangement');
            useEditingContextStore.setState({ enteredTrackId: inside.trackId, enteredClipId: inside.clipId, followPlayhead: false });
            const { isPlaying, seek } = useArrangementStore.getState();
            const within = (tick: number) => tick >= entered.startTick && tick < entered.startTick + entered.lengthTick;
            const { ticksPerBar, ticksPerBeat } = timebase(song);
            const to = clipTimeView(entered, { leftTick, pxPerTick }, { field: width, ticksPerBar, ticksPerBeat, atTick: inside.atTick ?? (within(editPoint()) ? editPoint() : undefined) });
            // Inside, Play plays what one sees, and what a hand plays goes into it: a clip whose start is
            // in sight from its start, a long one from where it was pressed.
            if (entered.startTick >= to.leftTick) pointBack();
            if (!isPlaying && !within(editPoint())) seek(entered.startTick);
            const lane = laneTop(inside.trackId);
            fly(to, {
                top: Math.min(lane, Math.max(yOrigin, lane - ABOVE_OPEN, 0)),
                draw,
            });
            return;
        }

        const back = home.current ?? { leftTick, pxPerTick, top: yOrigin };
        home.current = null;
        useUiViewStore.getState().giveRoomBack();
        useEditingContextStore.setState({ enteredClipId: null });
        editing.setStepEntry({ trackId: null });
        const left = song?.tracks.some((track) => track.clips.some((item) => item.id === from!.clipId));
        editing.setSelection('arrangement', { clipIds: left ? [from!.clipId] : [], noteIds: [] });
        document.querySelector<HTMLElement>('[data-surface-root="arrangement"]')?.focus({ preventScroll: true });
        fly(back, { top: back.top, draw });
    }, [inside]);
}
