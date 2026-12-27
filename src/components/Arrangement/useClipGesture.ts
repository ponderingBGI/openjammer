import { useEffect, useRef, useState } from 'react';
import type { Arrangement, ArrangementClip, ArrangementTrack } from '../../song/types';
import { deleteClips, duplicateClips, moveClips, slipClips, splitAt, trimClip } from '../../song/ops';
import type { Verb } from '../../song/verbs';
import { tracksLike } from '../../core/trackLike';
import { gridAt, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { timebase } from '../../song/time';
import { gainAt, gainHeight, movedInDb } from './clipShape';
import { scrollAtEdge } from './edgeScroll';
import { hearsOthers } from '../../song/groups';
import { pointAt } from '../../song/pointed';
import { clipEdgeZone, createRafPreview, ownPointerGesture, thresholdAxis, type GestureAxis } from './pointerGestureLifetime';

interface Gesture {
    previewBase: Arrangement;
    pointerId: number;
    startX: number;
    startY: number;
    originalScrollLeft: number;
    copy: boolean;
    slip: boolean;
    edge: 'start' | 'end' | null;
    axis: GestureAxis | null;
    active: boolean;
    selectedIds: string[];
    relativeOffset: number;
    /** The grid's step, in ticks. */
    step: number;
    /** Original start tick of the primary clip at drag start. */
    originTick: number;
    /** Arrangement surface rect cached at pointerDown (avoids per-frame layout read). */
    surfaceRect: { left: number; top: number } | null;
    /** Cached timebase of previewBase. */
    tb: ReturnType<typeof timebase>;
    candidates: number[];
    scroll: HTMLElement | null;
    /** The press was on the gain line. Pulled up or down it is the clip's level the hand has, pulled sideways the clip. */
    level: { from: number; place: number; y: number; gain: number } | null;
    copyTemplates?: Extract<Verb, { kind: 'addClip' }>[];
    /** The tracks the clips get when they are let go below them all, by the track each comes from. */
    below?: ReadonlyMap<string, ArrangementTrack>;
    cleanup?: () => void;
    finalVerbs?: Verb[];
    pointerType: string;
    previewFrame: ReturnType<typeof createRafPreview<PointerEvent>>;
}

const trackOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/** Whether the hand is under the last lane, where there is no track yet. */
const isBelow = (scroll: HTMLElement | null, { clientX, clientY }: { clientX: number; clientY: number }): boolean => {
    const lanes = scroll?.querySelector('.arrangement-lanes')?.getBoundingClientRect();
    return Boolean(lanes && clientY > lanes.bottom && scroll!.contains(document.elementFromPoint(clientX, clientY)));
};

export function useClipGesture(clip: ArrangementClip, trackId: string, pxPerTick: number, width: number, height: number, onClickSelect: (event: React.PointerEvent, phase: 'press' | 'release') => void, levelHeight = height) {
    const gesture = useRef<Gesture | null>(null);
    const mounted = useRef(true);
    const [dragging, setDragging] = useState<'move' | 'trim' | 'level' | null>(null);

    const finish = (commit: boolean) => {
        if (commit) gesture.current?.previewFrame.flush();
        else gesture.current?.previewFrame.cancel();
        const finalVerbs = gesture.current?.finalVerbs;
        gesture.current?.cleanup?.();
        const active = gesture.current?.active;
        const copied = gesture.current?.copyTemplates?.flatMap(({ clip: { id } }) => id ?? []) ?? [];
        gesture.current = null;
        if (mounted.current) setDragging(null);
        useEditingContextStore.getState().setDragActive(false);
        if (useEditingContextStore.getState().activeClipDragIds.length) useEditingContextStore.getState().setActiveClipDragIds([]);
        useEditingContextStore.getState().setClipDragPreview(null);
        useEditingContextStore.getState().setSnapIndicatorTick(null);
        if (active && commit) {
            if (finalVerbs) useArrangementStore.getState().previewGesture(finalVerbs);
            useArrangementStore.getState().commitGesture();
            // What the hand put down is what it goes on with.
            if (copied.length) useEditingContextStore.getState().setSelection('arrangement', { clipIds: copied });
        }
        else useArrangementStore.getState().abortGesture();
    };
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    /** The clip's level goes with the hand; the others that are chosen keep their distance from it. */
    const pullLevel = (g: Gesture, level: NonNullable<Gesture['level']>, event: PointerEvent | React.PointerEvent) => {
        level.place += (level.y - event.clientY) / levelHeight * (event.shiftKey ? 0.1 : 1);
        level.y = event.clientY;
        const gain = gainAt(level.place, levelHeight, event.shiftKey);
        if (gain === level.gain) return;
        level.gain = gain;
        const chosen = g.previewBase.tracks.flatMap((track) => track.clips).filter((item) => item.id && !item.locked && g.selectedIds.includes(item.id));
        useArrangementStore.getState().previewGesture(chosen.map((item) => {
            const its = item.id === clip.id ? gain : movedInDb(item.gain, level.from, gain);
            return { kind: 'setClipGain', clipId: item.id!, gain: its === 1 ? undefined : its };
        }));
    };

    const preview = (event: PointerEvent | React.PointerEvent) => {
        const g = gesture.current;
        const arrangement = useArrangementStore.getState().arrangement;
        if (!g || !arrangement) return;
        const dx = event.clientX - g.startX + ((g.scroll?.scrollLeft ?? 0) - g.originalScrollLeft);
        const dy = event.clientY - g.startY;
        const begins = !g.active;
        if (begins) {
            const axis = thresholdAxis(dx, dy, g.pointerType, g.copy);
            if (!axis) return;
            g.active = true;
            g.axis = axis;
            if (g.level && axis === 'horizontal') g.level = null;
            if (g.level) {
                const store = useArrangementStore.getState();
                store.abortGesture();
                store.beginGesture('Clip gain');
                setDragging('level');
            }
        }
        if (g.level) return pullLevel(g, g.level, event);
        if (begins) {
            if (g.copy) g.copyTemplates = duplicateClips(arrangement, g.selectedIds, 0, (prefix) => useArrangementStore.getState().mintId(prefix)).verbs.filter((verb): verb is Extract<Verb, { kind: 'addClip' }> => verb.kind === 'addClip');
            setDragging(g.edge || g.slip ? 'trim' : 'move');
            useEditingContextStore.getState().setDragActive(true);
            useEditingContextStore.getState().setActiveClipDragIds([...g.selectedIds, ...(g.copyTemplates ?? []).map((verb) => verb.clip.id).filter((id): id is string => id !== undefined)]);
        }
        const context = useEditingContextStore.getState();
        const shiftLock = event.shiftKey && !g.edge;
        const horizontalAllowed = !shiftLock || g.axis === 'horizontal';
        const verticalAllowed = !shiftLock || g.axis === 'vertical';
        const under = verticalAllowed ? (document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-track-id]') as HTMLElement | null)?.dataset.trackId : trackId;
        // A group has no clips of its own, nor has an effect that tracks share: over it a clip stays where it is.
        const hoveredTrackId = under && hearsOthers(g.previewBase.tracks, under) ? trackId : under;
        const below = !under && !g.edge && !g.slip && isBelow(g.scroll, event);
        if (below && !g.below) {
            const from = g.previewBase.tracks.filter((track) => track.clips.some((item) => item.id && !item.locked && g.selectedIds.includes(item.id)));
            const made = tracksLike(g.previewBase, from, useArrangementStore.getState().mintId);
            g.below = new Map(from.map((track, at) => [trackOf(track), made[at]!]));
        }
        const fresh = below ? [...g.below!.values()] : [];
        /** Those tracks, under all there are. */
        const added = fresh.map((track, at): Verb => ({ kind: 'addTrack', index: g.previewBase.tracks.length + at, track }));
        let rawDelta = horizontalAllowed ? Math.round(dx / pxPerTick) : 0;
        // What snaps is what the hand holds: the edge, or the clip by its start.
        const held = clip.startTick + (g.edge === 'end' ? clip.lengthTick : 0);
        const grabbedRaw = held + rawDelta;
        const relative = event.altKey && event.shiftKey;
        // What is inside a clip slides by ear: its keys are Ctrl and Shift, so Ctrl says nothing about the grid there.
        const snapInvert = !g.slip && (event.ctrlKey || event.metaKey);
        const snapRaw = relative ? grabbedRaw - g.relativeOffset : grabbedRaw;
        const snappedResult = snapTimeline({ rawTick: snapRaw, ...gridAt(g.tb, context.gridUnit, snapRaw, pxPerTick), anchorTicks: g.candidates, pxPerTick, mode: g.slip ? 'off' : context.snapMode, invert: snapInvert, target: context.snapTarget });
        const snapped = snappedResult.tick;
        context.setSnapIndicatorTick(snappedResult.indicatorTick);
        rawDelta = (relative ? snapped + g.relativeOffset : snapped) - held;
        if (g.slip) {
            useArrangementStore.getState().previewGesture(slipClips(g.previewBase, g.selectedIds, rawDelta).verbs);
        } else if (g.edge) {
            const edge = g.edge;
            const chosen = g.previewBase.tracks.flatMap((track) => track.clips).filter((item) => item.id && g.selectedIds.includes(item.id));
            useArrangementStore.getState().previewGesture(chosen.flatMap((item) => {
                // Each by as much as the hand moved, and none to less than a step of the grid.
                const least = Math.min(item.lengthTick, g.step);
                const end = item.startTick + item.lengthTick;
                const at = edge === 'start' ? Math.min(end - least, item.startTick + rawDelta) : Math.max(item.startTick + least, end + rawDelta);
                return trimClip(g.previewBase, [item.id!], edge, at).verbs;
            }));
        } else if (g.copy) {
            const primaryIndex = g.previewBase.tracks.findIndex((item) => (item.id ?? item.ref) === trackId);
            const hoveredIndex = g.previewBase.tracks.findIndex((item) => (item.id ?? item.ref) === hoveredTrackId);
            const trackDelta = hoveredIndex >= 0 && primaryIndex >= 0 ? hoveredIndex - primaryIndex : 0;
            const copies = (g.copyTemplates ?? []).map((verb) => ({ ...verb, clip: { ...verb.clip, startTick: Math.max(0, verb.clip.startTick + rawDelta) } }));
            // What is made is made as it is let go: until then the ghost shows it.
            g.finalVerbs = below ? [...added, ...copies.flatMap((verb) => { const own = g.below!.get(verb.trackId); return own ? [{ ...verb, trackId: trackOf(own) }] : []; })] : undefined;
            useArrangementStore.getState().previewGesture(below ? [] : copies.map((verb) => {
                const sourceIndex = g.previewBase.tracks.findIndex((item) => (item.id ?? item.ref) === verb.trackId);
                const targetIndex = Math.max(0, Math.min(g.previewBase.tracks.length - 1, sourceIndex + trackDelta));
                const target = g.previewBase.tracks[targetIndex];
                return { ...verb, trackId: target ? trackOf(target) : verb.trackId };
            }));
        } else {
            const ripple = context.editMode === 'ripple';
            const moved = moveClips(g.previewBase, g.selectedIds, rawDelta, { ripple, toTrackId: below ? trackId : hoveredTrackId }).verbs;
            const finalVerbs = below ? [...added, ...moved.map((verb) => (verb.kind === 'moveClip' && verb.trackId ? { ...verb, trackId: trackOf(g.below!.get(verb.trackId)!) } : verb))] : moved;
            g.finalVerbs = finalVerbs;
            // Keep the dragged ClipView mounted while crossing lanes. The final
            // track reassignment is applied atomically on pointer-up.
            useArrangementStore.getState().previewGesture(below || (hoveredTrackId && hoveredTrackId !== trackId)
                ? moveClips(g.previewBase, g.selectedIds, rawDelta, { ripple, toTrackId: trackId }).verbs
                : finalVerbs);
        }
        if (!g.edge && !g.slip) {
            useEditingContextStore.getState().setClipDragPreview({
                clipId: clip.id!,
                sourceTrackId: trackId,
                hoveredTrackId: hoveredTrackId && hoveredTrackId !== trackId ? hoveredTrackId : '',
                below: fresh,
                x: event.clientX - (g.surfaceRect?.left ?? 0),
                y: event.clientY - (g.surfaceRect?.top ?? 0),
                width,
                height,
                copy: g.copy,
                tick: clip.startTick + rawDelta,
                originTick: g.originTick,
                locked: clip.locked === true,
            });
        }
    };

    /**
     * ERASE and KNIFE on the Song (U11).
     *
     * Both are pressed here rather than on the surface because a clip's own
     * press already owns the pointer (`stopPropagation` below), and because they
     * are the same act the piano roll's `X` and `K` perform one level down —
     * "one vocabulary for hand, keyboard, palette and agent" (spec §1.8).
     *
     * They lower to the SHIPPED verbs and nothing new: `deleteClips` for the
     * erase stroke, `splitAt` for the cut. Neither invents a model.
     */
    const eraseStroke = useRef<{ pointerId: number; base: Arrangement; ids: Set<string>; cleanup: () => void } | null>(null);

    /** The snapped song tick under a pointer inside THIS clip's element. */
    const tickUnderPointer = (event: Pick<PointerEvent, 'clientX' | 'ctrlKey' | 'metaKey'>, element: HTMLElement): number => {
        const base = useArrangementStore.getState().arrangement;
        const raw = clip.startTick + (event.clientX - element.getBoundingClientRect().left) / pxPerTick;
        if (!base) return Math.round(raw);
        const context = useEditingContextStore.getState();
        const tb = timebase(base);
        const anchors: number[] = [];
        if (context.snapTarget !== 'grid') {
            for (const track of base.tracks) for (const item of track.clips) anchors.push(item.startTick, item.startTick + item.lengthTick);
            for (const location of base.locations ?? []) anchors.push(location.startTick, ...(location.endTick == null ? [] : [location.endTick]));
        }
        const result = snapTimeline({
            rawTick: raw,
            ...gridAt(tb, context.gridUnit, raw, pxPerTick),
            anchorTicks: anchors,
            pxPerTick,
            mode: context.snapMode,
            invert: event.ctrlKey || event.metaKey,
            target: context.snapTarget,
        });
        return Math.round(result.tick);
    };

    const addErased = (clipId: string) => {
        const stroke = eraseStroke.current;
        if (!stroke || stroke.ids.has(clipId)) return;
        stroke.ids.add(clipId);
        useArrangementStore.getState().previewGesture(deleteClips(stroke.base, [...stroke.ids]).verbs);
    };

    const finishEraseStroke = (commit: boolean) => {
        const stroke = eraseStroke.current;
        if (!stroke) return;
        stroke.cleanup();
        eraseStroke.current = null;
        // N2: the erase stroke never sets `dragActive`, so it does not clear it.
        // Clearing a flag you did not raise is how one gesture ends another's.
        if (!commit || !stroke.ids.size) { useArrangementStore.getState().abortGesture(); return; }
        useArrangementStore.getState().commitGesture();
        useEditingContextStore.getState().setSelection('arrangement', { clipIds: [] });
    };

    return {
        dragging,
        tickUnderPointer,
        onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            const tool = useEditingContextStore.getState().viewports.arrangement.tool;
            const element = event.currentTarget;
            /*
             * ERASE — press deletes this clip, drag deletes every clip the
             * stroke sweeps, and the whole stroke is ONE history entry. Locked
             * clips are excluded by `deleteClips` itself; a stroke that lands on
             * nothing aborts rather than writing an empty entry.
             */
            if (tool === 'erase' && clip.id) {
                const base = useArrangementStore.getState().arrangement;
                if (!base || eraseStroke.current) return;
                const pointerId = event.pointerId;
                useArrangementStore.getState().beginGesture('Erase clips');
                eraseStroke.current = { pointerId, base, ids: new Set<string>(), cleanup: () => undefined };
                eraseStroke.current.cleanup = ownPointerGesture(pointerId, {
                    move: (nativeEvent) => {
                        const id = document.elementFromPoint(nativeEvent.clientX, nativeEvent.clientY)?.closest<HTMLElement>('.arrangement-clip')?.dataset.clipId;
                        if (id) addErased(id);
                    },
                    commit: () => finishEraseStroke(true),
                    abort: () => finishEraseStroke(false),
                }, 'arrangement', scrollAtEdge(event, 'xy'));
                try { element.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
                addErased(clip.id);
                return;
            }
            /*
             * KNIFE — one press cuts this clip in two at the snapped tick under
             * the pointer, through the same `splitAt` that `S` and the agent's
             * `splitAt` op use. A press on the clip's own edge is not a cut:
             * `splitAt` emits nothing, so nothing lands in history.
             */
            if (tool === 'knife' && clip.id) {
                const base = useArrangementStore.getState().arrangement;
                if (!base) return;
                const store = useArrangementStore.getState();
                const result = splitAt(base, [clip.id], tickUnderPointer(event, element), store.mintId);
                useEditingContextStore.getState().setSnapIndicatorTick(null);
                if (!result.verbs.length) return;
                store.apply(result.verbs);
                useEditingContextStore.getState().setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] });
                return;
            }
            onClickSelect(event, 'press');
            const arrangement = useArrangementStore.getState().arrangement;
            if (!arrangement || !clip.id) return;
            const selection = useEditingContextStore.getState().viewports.arrangement.selection.clipIds;
            const selectedIds = selection.includes(clip.id) ? selection : [clip.id];
            const zone = clipEdgeZone(width, event.pointerType);
            const x = event.clientX - event.currentTarget.getBoundingClientRect().left;
            const edge = x <= zone ? 'start' : x >= width - zone ? 'end' : null;
            const context = useEditingContextStore.getState();
            const slip = (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey;
            if (slip && context.editMode === 'lock') return;
            const candidates: number[] = [];
            if (context.snapTarget !== 'grid') {
                for (const track of arrangement.tracks) for (const item of track.clips) if (item.id !== clip.id) candidates.push(item.startTick, item.startTick + item.lengthTick);
                for (const location of arrangement.locations ?? []) candidates.push(location.startTick, ...(location.endTick == null ? [] : [location.endTick]));
                if (!useArrangementStore.getState().isPlaying) candidates.push(useArrangementStore.getState().playheadTick);
            }
            const held = clip.startTick + (edge === 'end' && !slip ? clip.lengthTick : 0);
            const tb = timebase(arrangement);
            const { gridUnitTicks, relativeOffsetTick } = gridAt(tb, context.gridUnit, held, pxPerTick);
            const step = gridUnitTicks ?? 1;
            const gridNearest = Math.round((held - relativeOffsetTick) / step) * step + relativeOffsetTick;
            const allCandidates = [gridNearest, ...candidates];
            const nearest = allCandidates.reduce((best, value) => Math.abs(value - held) < Math.abs(best - held) ? value : best);
            const scroll = event.currentTarget.closest('.arrangement-scroll') as HTMLElement | null;
            const surface = document.querySelector<HTMLElement>('[data-surface-root="arrangement"]');
            const surfaceBox = surface?.getBoundingClientRect();
            const surfaceRect = surfaceBox ? { left: surfaceBox.left, top: surfaceBox.top } : null;
            // Alt+drag copies; Alt+Shift is the distinct relative-snap gesture.
            // Keeping those modes exclusive prevents a relative move from
            // silently becoming a duplicate with snapping inverted.
            const copy = event.altKey && !event.shiftKey && !slip;
            const previewFrame = createRafPreview<PointerEvent>(preview);
            const onLine = !copy && !slip && !clip.locked && (event.target as Element).closest('.arrangement-clip__level');
            const level = onLine ? { from: clip.gain ?? 1, place: gainHeight(clip.gain), y: event.clientY, gain: clip.gain ?? 1 } : null;
            gesture.current = { level, previewBase: arrangement, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, originalScrollLeft: scroll?.scrollLeft ?? 0, copy, slip, edge: slip ? null : edge, axis: null, active: false, selectedIds, relativeOffset: held - nearest, step, originTick: clip.startTick, surfaceRect, tb, candidates, scroll, pointerType: event.pointerType, previewFrame };
            useEditingContextStore.setState({ followPlayhead: false });
            const releasePointer = ownPointerGesture(event.pointerId, {
                move: (nativeEvent) => gesture.current?.previewFrame.schedule(nativeEvent),
                commit: (nativeEvent) => {
                    if (!gesture.current) return;
                    // The last move may still wait for its frame.
                    gesture.current.previewFrame.flush();
                    const pressed = !gesture.current.active && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
                    finish(true);
                    if (pressed) pointAt(tickUnderPointer(nativeEvent, element));
                },
                abort: () => { if (gesture.current) finish(false); },
            }, 'arrangement', scrollAtEdge(event, 'xy'));
            gesture.current.cleanup = releasePointer;
            try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
            useArrangementStore.getState().beginGesture(slip ? 'Slip clip contents' : edge ? `Trim clip ${edge}` : copy ? 'Duplicate clips' : 'Move clips');
        },
        onPointerCancel: () => { if (eraseStroke.current) finishEraseStroke(false); if (gesture.current) finish(false); },
        deleteSelection: () => {
            const arrangement = useArrangementStore.getState().arrangement;
            if (!arrangement) return;
            const ids = useEditingContextStore.getState().viewports.arrangement.selection.clipIds;
            useArrangementStore.getState().apply(deleteClips(arrangement, ids).verbs);
        },
    };
}
