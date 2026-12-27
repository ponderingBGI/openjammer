import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Hint, IconDownload } from '@openjammer/oj-ui';
import { useArrangementStore } from '../../store/arrangementStore';
import { gridAt, snapTimeline, useEditingContextStore, type GridUnit } from '../../store/editingContextStore';
import { LANE_HEIGHT, useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useBindingSet } from '../../keymap/useKeymap';
import { arrangementLengthTicks, barStart, DEFAULT_PPQ, formatBarBeat, meterAt, timebase } from '../../song/time';
import { useFollowsDock } from '../Dock/dockMotion';
import { TimelineNotices } from './TimelineNotices';
import { RulerStack } from './RulerStack';
import { rulerHeight } from './rulerHeight';
import { HandMarks } from './HandMarks';
import { GridLayer } from './GridLayer';
import { useSoundDrop } from './useSoundDrop';
import { SoundGhosts } from './SoundGhosts';
import { TrackLaneView } from './TrackLaneView';
import { MasterButton, MasterLane } from './MasterLane';
import { useExportPress } from '../Export/useExportPress';
import { ShareButton } from './ShareButton';
import { compare, useMaster } from '../../core/compare';
import { PlayheadLayer } from './PlayheadLayer';
import { LANES_STEP, useTimelineView } from './useTimelineView';
import { registerScrollWriter } from './usePlayheadTransform';
import { useTimelineRing } from './useTimelineRing';
import { SongStrip } from './SongStrip';
import { holdMarked, pullMarkedLevel } from './holdMarked';
import { ABOVE_OPEN, useClipFlight } from './useClipFlight';
import { addMarker, createClip, loopRangeForEdge } from '../../song/ops';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { useLook } from '../../steps/look';
import { useGraphStore } from '../../store/graphStore';
import { pressSpace } from '../../core/toggleTransport';
import type { Arrangement } from '../../song/types';
import { emptySong } from '../../song/emptySong';
import { firstLane, instruments, type OpenLane } from '../../song/beginSong';
import { prefersReducedMotion } from '../../motion/spring';
import { cardsOfTrack, waitingLanes } from './cardLanes';
import { chosenInSongAt } from '../../song/chosen';
import { levelled } from '../../song/stretch';
import { dropPlayed, hearTempo } from '../../song/hands';
import { keepLatest, phraseLies, playedOn, useInk } from '../../song/ink';
import { playSong } from '../../song/playInk';
import { pointAt, pointBack } from '../../song/pointed';
import { useShallow } from 'zustand/react/shallow';
import { HINTS } from '../../hints';
import './ArrangementSurface.css';
import './DragGhost.css';
import './gestureHandles.css';
import { DragGhostLayer, LanesToBe } from './DragGhost';
import { NextLane } from './NextLane';
import { askOnOpenGround } from './openGround';
import { Seam, type Opening } from './Seam';
import { AUTOMATION_LANE_HEIGHT } from './automationLine';
import { TAKE_HEIGHT } from './takeLane';
import { announce } from '../../a11y/announce';
import { takeRows } from '../../song/takes';
import { chosenSpans } from '../PianoRoll/actions';
import { boxBetween, type Box } from '../PianoRoll/geometry';
import { chooseAll, copySelection, cutSelection, deleteSelection, duplicateSelection, editPoint, hearTake, loopFromSelection, makeRoom, moveChosenDown, muteSelection, nameChosenTime, nudgeChosen, paste, splitSelectedRange, splitSelectionAt, takeTimeOut } from '../../song/editingActions';
import { FIRST_BARS, laneFor, STRETCH_PX, stretchInSight, virtualizationWindow } from './geometry';
import { abortOwnedPointerGestures, ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import { scrollAtEdge } from './edgeScroll';
import { hearsOthers, isGroup } from '../../song/groups';
import { doubleChosen } from './laneTools';
import { chosenGroup, fold, groupChosen, inSight, tracksOfLanes, ungroupChosen } from './groupLanes';

/** How high the lane of an instrument is that has nothing to play yet. */
const WAITING_LANE_HEIGHT = 34;
/** So far above and below what can be seen there are lanes, at least: a row is there before it is scrolled to. */
const LANES_AROUND = 600;
const EMPTY_NAMES: (string | undefined)[] = [];

/** What the lanes are drawn for: how close, and which stretch of time. */
interface Drawn { pxPerTick: number; visibleStartTick: number; visibleEndTick: number }

/** `now`, once it has been the same for a moment. */
function useSettled({ pxPerTick, visibleStartTick, visibleEndTick }: Drawn): Drawn {
    const [settled, setSettled] = useState<Drawn>({ pxPerTick, visibleStartTick, visibleEndTick });
    useEffect(() => {
        const timer = setTimeout(() => setSettled((was) => (was.pxPerTick === pxPerTick && was.visibleStartTick === visibleStartTick && was.visibleEndTick === visibleEndTick ? was : { pxPerTick, visibleStartTick, visibleEndTick })), 120);
        return () => clearTimeout(timer);
    }, [pxPerTick, visibleStartTick, visibleEndTick]);
    return settled;
}

/** A clip in the bar at `tick`, or in as much of it as the clips beside it leave free. */
function clipInBar(song: Arrangement, trackId: string, tick: number): void {
    const clips = song.tracks.find((track) => (track.id ?? track.ref) === trackId)?.clips ?? [];
    const tb = timebase(song);
    const bar = barStart(tb, tick);
    const from = Math.max(bar, ...clips.map((clip) => clip.startTick + clip.lengthTick).filter((end) => end <= tick));
    const to = Math.min(bar + meterAt(tb, bar).ticksPerBar, ...clips.map((clip) => clip.startTick).filter((start) => start > tick));
    const store = useArrangementStore.getState();
    const made = createClip(song, trackId, from, to - from, store.mintId);
    store.apply(made.verbs);
    useEditingContextStore.getState().setSelection('arrangement', { clipIds: made.selectedClipIds ?? [] });
    pointAt(from);
    if (made.selectedClipIds?.[0]) useTrackLaneViewStore.getState().enterClip(trackId, made.selectedClipIds[0], tick);
}

/** Into the clip that is chosen, if there are notes in it. `false`: none is chosen, and the key is someone else's. */
function enterChosenClip(): boolean {
    const { arrangement } = useArrangementStore.getState();
    const chosen = useEditingContextStore.getState().viewports.arrangement.selection.clipIds[0];
    const track = arrangement?.tracks.find((item) => item.clips.some((clip) => clip.id === chosen));
    const clip = track?.clips.find((item) => item.id === chosen);
    if (!track || !clip) return false;
    if (arrangement!.sources?.[clip.sourceId]?.kind === 'midi') useTrackLaneViewStore.getState().enterClip(track.id ?? track.ref, clip.id!);
    return true;
}

/** Open the group that is chosen, or fold it. `false`: none is. */
function foldChosen(): boolean {
    const group = chosenGroup();
    if (group) fold(group);
    return group !== undefined;
}

/** Escape beside an open clip: first what is chosen, then the clip. */
function leaveWithNothingChosen(): boolean {
    const { inside, leaveClip } = useTrackLaneViewStore.getState();
    const { selection } = useEditingContextStore.getState().viewports.arrangement;
    if (!inside || selection.timeRange || Object.values(selection).some((ids) => Array.isArray(ids) && ids.length)) return false;
    leaveClip();
    return true;
}

export function ArrangementSurface({ active, visible = active, songNodeId }: { active: boolean; visible?: boolean; songNodeId: string | null }) {
    const exporting = useExportPress();
    /** A song that has no track, as one all of them were taken out of, is the empty timeline again. */
    const today = useArrangementStore((state) => (state.arrangement?.tracks.length ? state.arrangement : null));
    const then = useLook((state) => state.looked?.song);
    const song = then ? (then.tracks.length ? then : null) : today;
    /** Another moment is only looked at: the view, and the clip that is open, stay today's. */
    const looksBack = then !== undefined;
    /*
     * Before there is a song the timeline is already the one it will be: the
     * same ruler, the same grid, and the first track under the name of the
     * instrument the keys play. Nothing jumps when the first clip lands.
     */
    const hasSong = song !== null;
    const connections = useGraphStore((state) => (hasSong ? null : state.connections));
    const played = useInk(useShallow(playedOn));
    const all = useGraphStore(useShallow(instruments));
    // A card called something else gives its lane that name at once.
    const names = useGraphStore(useShallow((state) => (hasSong ? EMPTY_NAMES : [...state.nodes.values()].map((node) => node.name))));
    const first = useMemo(() => {
        if (hasSong || !connections) return undefined;
        void names;
        return firstLane(played, { nodes: useGraphStore.getState().nodes, connections }, all);
    }, [hasSong, connections, played, all, names]);
    const blank = useMemo(() => emptySong(first?.name, first?.instrument), [first]);
    const arrangement = song ?? blank;
    const more = waitingLanes(arrangement.tracks, played, all);
    /** They stand low, so that those of a big patch do not push the song out of sight, until something is played on them. */
    const waitingHeight = (lane: OpenLane) => (played.includes(lane.instrument) ? LANE_HEIGHT : WAITING_LANE_HEIGHT);
    const follow = useFollowsDock<HTMLDivElement>();
    // Not where it is: that is the scroller's, which moves what is here already.
    const viewport = useEditingContextStore(useShallow(({ viewports: { arrangement: { pxPerTick, tool, selection } } }) => ({ pxPerTick, tool, selection })));
    const gridUnit = useEditingContextStore((state) => state.gridUnit);
    const snapMode = useEditingContextStore((state) => state.snapMode);
    const laneHeights = useTrackLaneViewStore((state) => state.laneHeights);
    const openClips = useTrackLaneViewStore((state) => state.openLanes);
    const inside = useTrackLaneViewStore((state) => state.inside);
    const automationLaneByTrack = useTrackLaneViewStore((state) => state.automationLaneByTrack);
    const takesByTrack = useTrackLaneViewStore((state) => state.takesByTrack);
    const folds = useTrackLaneViewStore((state) => state.folds);
    const loopEnabled = useArrangementStore((state) => state.loopEnabled);
    const headerWidth = useTrackLaneViewStore((state) => state.headerWidth);
    const dragActive = useEditingContextStore((state) => state.dragActive);
    const activeClipDragIds = useEditingContextStore((state) => state.activeClipDragIds);
    const snapIndicatorTick = useEditingContextStore((state) => state.snapIndicatorTick);
    const master = useMaster();
    const tb = useMemo(() => timebase(arrangement), [arrangement]);
    const lengthTicks = arrangementLengthTicks(arrangement);
    const sections = useMemo(() => (arrangement.locations ?? []).filter((location) => location.kind !== 'loop' && location.kind !== 'punch'), [arrangement.locations]);
    const ruler = rulerHeight(sections);
    const { scrollRef, place, originRef, view, field, onScroll, zoomBy, zoomStep, glideTo, showNow, fit, seeAll, bringIntoSight } = useTimelineView({ headerWidth, rulerHeight: ruler, ticksPerBar: tb.ticksPerBar, exact: Object.keys(openClips).length > 0 });
    // Ref'd for the key bindings, which are registered once and not on every zoom.
    const isBlank = song === null;
    /** All of what came out of a loop is in sight, wherever the hand that pulled it had the view, and stays with what plays. */
    const onUnrolled = useCallback((from: number, to: number) => {
        useEditingContextStore.setState({ followPlayhead: true });
        seeAll(from, to);
    }, [seeAll]);
    const empty = !arrangement.tracks.some((track) => track.clips.length);
    const fitAll = () => fit(empty ? FIRST_BARS * tb.ticksPerBar : lengthTicks);
    const live = useRef({ field, fitAll, glideTo, zoomStep, bringIntoSight });
    useEffect(() => { live.current = { field, fitAll, glideTo, zoomStep, bringIntoSight }; });
    // A song that comes in, or is opened, is seen from its first bar to its last.
    const wasEmpty = useRef(empty);
    useEffect(() => {
        // Closed, the timeline has no width: it is seen once it opens.
        if (field <= 1 || looksBack) return;
        if (wasEmpty.current && !empty && !useArrangementStore.getState().isPlaying) seeAll(0, lengthTicks);
        wasEmpty.current = empty;
    }, [empty, field, lengthTicks, seeAll, looksBack]);
    useEffect(() => {
        if (isBlank && !looksBack) useEditingContextStore.getState().setViewport('arrangement', { leftTick: 0, pxPerTick: field / (FIRST_BARS * tb.ticksPerBar) });
    }, [isBlank, field, tb.ticksPerBar, looksBack]);
    const { ring, ...rightButton } = useTimelineRing(scrollRef);
    const { clipIds, noteIds } = viewport.selection;
    // What an edit or an undo leaves chosen is seen, unless the view is on its way with the music.
    useEffect(() => {
        const { followPlayhead, selectionHistoryBySurface: { arrangement: { depth } } } = useEditingContextStore.getState();
        // While a frame is being drawn the view is the hand's.
        if (!depth && !(useArrangementStore.getState().isPlaying && followPlayhead)) live.current.bringIntoSight(chosenSpans());
    }, [clipIds, noteIds]);
    const [marquee, setMarquee] = useState<Box | null>(null);
    const [drawGhost, setDrawGhost] = useState<Box | null>(null);
    const [opening, setOpening] = useState<Opening | null>(null);
    // From the canvas too: the hands are on the notes.
    useBindingSet(useMemo(() => ({
        id: 'timeline-ink',
        scope: 'global' as const,
        entries: [{
            actionId: 'timeline.keepInk',
            guard: (event: KeyboardEvent) => visible && !event.repeat && !(event.target instanceof Element && event.target.closest('button, a, input, textarea, select, [role="button"], [role="slider"], [data-port-id]')),
            run: () => { hearTempo(); return keepLatest(); },
        }, {
            actionId: 'timeline.dropInk',
            first: true,
            guard: (event: KeyboardEvent) => visible && !event.repeat && !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]')),
            run: () => dropPlayed(),
        }],
    }), [visible]));
    useBindingSet(useMemo(() => ({
        id: 'arrangement-surface',
        scope: 'surface' as const,
        surface: 'arrangement' as const,
        entries: [
            // `inherit: true` marks what goes on working inside a clip: history, the
            // transport, the loop and marks, the view and its grid, and the way out. The
            // rest is about whole clips, and never reaches the one whose notes are in hand.
            { actionId: 'arrangement.transport', inherit: true, guard: (event: KeyboardEvent) => !event.repeat, run: () => { pressSpace(); return true; } },
            { actionId: 'arrangement.undo', inherit: true, run: () => { useHistoryStore.getState().undo(); return true; } },
            { actionId: 'arrangement.redo', inherit: true, run: () => { useHistoryStore.getState().redo(); return true; } },
            { actionId: 'arrangement.selectionUndo', inherit: true, run: () => { useEditingContextStore.getState().undoSelection('arrangement'); return true; } },
            { actionId: 'arrangement.selectionRedo', inherit: true, run: () => { useEditingContextStore.getState().redoSelection('arrangement'); return true; } },
            { actionId: 'arrangement.cut', run: () => { cutSelection(); return true; } },
            { actionId: 'arrangement.copy', run: () => { copySelection(); return true; } },
            { actionId: 'arrangement.paste', run: () => { paste(); return true; } },
            { actionId: 'arrangement.zoomToSelection', defaultBinding: { key: 'z', shift: true }, run: () => { const context = useEditingContextStore.getState(); const range = context.viewports.arrangement.selection.timeRange; const clips = useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips).filter((clip) => clip.id && context.viewports.arrangement.selection.clipIds.includes(clip.id)); const from = range?.fromTick ?? (clips?.length ? Math.min(...clips.map((clip) => clip.startTick)) : null); const to = range?.toTick ?? (clips?.length ? Math.max(...clips.map((clip) => clip.startTick + clip.lengthTick)) : null); if (from !== null && to !== null && to > from) { const pxPerTick = Math.min(1, live.current.field * 0.9 / (to - from)); live.current.glideTo({ leftTick: Math.max(0, from - live.current.field * 0.05 / pxPerTick), pxPerTick }); } return true; } },
            ...['arrangement.delete', 'arrangement.deleteBackspace'].map((actionId) => ({ actionId, run: () => { const context = useEditingContextStore.getState(); const sectionIds = context.viewports.arrangement.selection.sectionIds; if (sectionIds.length) { useArrangementStore.getState().apply(sectionIds.map((locationId) => ({ kind: 'removeLocation' as const, locationId }))); context.clearSelection('arrangement'); } else deleteSelection(); return true; } })),
            { actionId: 'arrangement.group', run: () => { groupChosen(); return true; } },
            { actionId: 'arrangement.ungroup', run: () => { ungroupChosen(); return true; } },
            { actionId: 'arrangement.duplicate', run: () => { if (!duplicateSelection()) doubleChosen(); return true; } },
            ...([['arrangement.nudgeLeft', -1, 'grid'], ['arrangement.nudgeRight', 1, 'grid'], ['arrangement.nudgeLeftFine', -1, 'fine'], ['arrangement.nudgeRightFine', 1, 'fine']] as const).map(([actionId, way, step]) => ({ actionId, run: () => nudgeChosen(way, step) })),
            { actionId: 'arrangement.split', run: () => { if (!splitSelectedRange()) splitSelectionAt(editPoint()); return true; } },
            { actionId: 'arrangement.compare', defaultBinding: { key: 'c' }, guard: (event: KeyboardEvent) => !event.repeat, run: () => { void compare(); return true; } },
            ...([['arrangement.nextTake', 1], ['arrangement.previousTake', -1]] as const).map(([actionId, way]) => ({ actionId, guard: () => !useEditingContextStore.getState().dragActive, run: () => { const heard = hearTake(way); if (heard) announce(`Take ${heard.take} of ${heard.of}.`); return true; } })),
            { actionId: 'arrangement.toggleRipple', run: () => { const context = useEditingContextStore.getState(); context.setEditMode(context.editMode === 'ripple' ? 'slide' : 'ripple'); return true; } },
            { actionId: 'arrangement.escape', inherit: true, guard: () => !useEditingContextStore.getState().dragActive, run: () => { if (!leaveWithNothingChosen()) useEditingContextStore.getState().clearSelection('arrangement'); return true; } },
            // Of a clip that was chosen and something played, the one that came last.
            { actionId: 'arrangement.openPianoRoll', run: () => keepLatest(chosenInSongAt()) || foldChosen() || enterChosenClip() },
            { actionId: 'arrangement.enter', inherit: true, defaultBinding: { key: 'e' }, run: () => { if (useTrackLaneViewStore.getState().inside) useTrackLaneViewStore.getState().leaveClip(); else if (!foldChosen()) enterChosenClip(); return true; } },
            { actionId: 'arrangement.exit', inherit: true, defaultBinding: { key: 'q' }, run: () => { if (useTrackLaneViewStore.getState().inside) useTrackLaneViewStore.getState().leaveClip(); else useUiViewStore.getState().setDockOpen(false); return true; } },
            { actionId: 'arrangement.playFromSelection', inherit: true, fromCanvas: true, defaultBinding: { key: ' ', shift: true }, guard: (event) => !event.repeat, run: () => { const store = useArrangementStore.getState(); const range = useEditingContextStore.getState().viewports.arrangement.selection.timeRange; const loop = store.arrangement?.locations?.find((location) => location.kind === 'loop'); store.seek(range?.fromTick ?? loop?.startTick ?? store.playheadTick); useEditingContextStore.setState({ followPlayhead: true }); playSong(); return true; } },
            { actionId: 'arrangement.fitSong', inherit: true, defaultBinding: { key: '0', ctrl: true }, run: () => { live.current.fitAll(); return true; } },
            ...([['arrangement.zoomIn', '=', 1.25], ['arrangement.zoomOut', '-', 0.8]] as const).map(([actionId, key, factor]) => ({ actionId, inherit: true, defaultBinding: { key }, run: () => { live.current.zoomStep(useArrangementStore.getState().currentTick(), factor); return true; } })),
            { actionId: 'arrangement.snapToggle', inherit: true, defaultBinding: { key: 'g', alt: true }, run: () => { useEditingContextStore.getState().toggleSnap(); return true; } },
            { actionId: 'arrangement.follow', inherit: true, defaultBinding: { key: 'f' }, run: () => { useEditingContextStore.setState({ followPlayhead: true }); return true; } },
            { actionId: 'arrangement.home', inherit: true, fromCanvas: true, defaultBinding: { key: 'Home' }, run: () => { useArrangementStore.getState().seek(0); live.current.bringIntoSight([[0, 0]]); return true; } },
            { actionId: 'arrangement.end', inherit: true, fromCanvas: true, defaultBinding: { key: 'End' }, run: () => { const arr = useArrangementStore.getState().arrangement; if (arr) { const end = arrangementLengthTicks(arr); useArrangementStore.getState().seek(end); live.current.bringIntoSight([[end, end]]); } return true; } },
            { actionId: 'arrangement.selectAll', defaultBinding: { key: 'a', ctrl: true }, run: chooseAll },
            { actionId: 'arrangement.loop', inherit: true, fromCanvas: true, defaultBinding: { key: 'l' }, run: (event: KeyboardEvent) => loopFromSelection(event.timeStamp || undefined) || true },
            ...([['arrangement.loopIn', 'i', 'in'], ['arrangement.loopOut', 'o', 'out']] as const).map(([actionId, key, edge]) => ({ actionId, inherit: true, fromCanvas: true, defaultBinding: { key }, guard: () => useUiViewStore.getState().dockOpen, run: () => {
                const store = useArrangementStore.getState();
                const arr = store.arrangement;
                if (!arr) return true;
                const loop = arr.locations?.find((location) => location.kind === 'loop');
                const timing = timebase(arr);
                const context = useEditingContextStore.getState();
                const unit = gridAt(timing, context.gridUnit, store.currentTick(), context.viewports.arrangement.pxPerTick, true).gridUnitTicks ?? timing.ticksPerBar;
                const range = loopRangeForEdge(loop, store.currentTick(), edge, unit);
                store.apply({ kind: 'setLoopRange', location: { id: loop?.id ?? store.mintId('location'), name: loop?.name ?? 'Loop', kind: 'loop', ...range } });
                return true;
            } })),
            { actionId: 'arrangement.punch', defaultBinding: { key: 'p' }, run: () => { const store = useArrangementStore.getState(); store.setPunchEnabled(!store.punchEnabled); return true; } },
            { actionId: 'arrangement.metronome', inherit: true, fromCanvas: true, defaultBinding: { key: 'm' }, run: () => { const store = useArrangementStore.getState(); store.setClick(!store.clickEnabled); return true; } },
            { actionId: 'arrangement.addMarker', inherit: true, defaultBinding: { key: 'm', ctrl: true }, run: () => { if (nameChosenTime()) return true; const store = useArrangementStore.getState(); const arr = store.arrangement; if (!arr) return false; const result = addMarker(arr, store.currentTick(), store.mintId); if (result.verbs.length) store.apply(result.verbs); return result.verbs.length > 0; } },
            { actionId: 'arrangement.muteClips', defaultBinding: { key: '0' }, run: () => { muteSelection(); return true; } },
            { actionId: 'arrangement.insertTime', defaultBinding: { key: 'e', ctrl: true }, run: () => makeRoom() || true },
            { actionId: 'arrangement.deleteTime', defaultBinding: { key: 'Backspace', ctrl: true, shift: true }, run: () => takeTimeOut() || true },
            // The same tools for clips and for notes. While letters put notes in, they are letters.
            ...([['arrangement.tool.select', 'select'], ['arrangement.tool.draw', 'draw'], ['arrangement.tool.erase', 'erase'], ['arrangement.tool.knife', 'knife']] as const).map(([actionId, tool]) => ({ actionId, inherit: true, guard: () => useEditingContextStore.getState().stepEntry.trackId === null, run: () => { useEditingContextStore.getState().setViewport('arrangement', { tool }); return true; } })),
            ...([['arrangement.gridCoarser', '[', -1], ['arrangement.gridFiner', ']', 1]] as const).map(([actionId, key, direction]) => ({ actionId, inherit: true, defaultBinding: { key }, run: () => { const units: GridUnit[] = ['none', 'bar', 'beat', '1/2', '1/4', '1/8', '1/16', '1/32']; const context = useEditingContextStore.getState(); const current = Math.max(0, units.indexOf(context.gridUnit)); context.setGridUnit(units[Math.max(0, Math.min(units.length - 1, current + direction))]!); return true; } })),
            ...([['arrangement.markerPrevious', 'ArrowLeft', -1], ['arrangement.markerNext', 'ArrowRight', 1]] as const).map(([actionId, key, direction]) => ({ actionId, defaultBinding: { key, ctrl: true }, run: () => { const store = useArrangementStore.getState(); const tick = store.currentTick(); const points = (store.arrangement?.locations ?? []).filter((item) => item.kind !== 'loop' && item.kind !== 'punch').map((item) => item.startTick).sort((a, b) => a - b); const target = direction < 0 ? points.filter((point) => point < tick).at(-1) : points.find((point) => point > tick); if (target !== undefined) store.seek(target); return true; } })),
            ...([['arrangement.nudgeBarLeft', 'ArrowLeft', -1], ['arrangement.nudgeBarRight', 'ArrowRight', 1]] as const).map(([actionId, key, way]) => ({ actionId, defaultBinding: { key, alt: true }, run: () => nudgeChosen(way, 'bar') })),
            ...([['arrangement.moveTrackUp', 'ArrowUp', -1], ['arrangement.moveTrackDown', 'ArrowDown', 1]] as const).map(([actionId, key, way]) => ({ actionId, defaultBinding: { key }, run: () => moveChosenDown(way) })),
            ...([['arrangement.selectSpatialLeft', 'ArrowLeft', 'horizontal', -1], ['arrangement.selectSpatialRight', 'ArrowRight', 'horizontal', 1], ['arrangement.selectSpatialUp', 'ArrowUp', 'vertical', -1], ['arrangement.selectSpatialDown', 'ArrowDown', 'vertical', 1]] as const).map(([actionId, key, axis, direction]) => ({ actionId, defaultBinding: { key, ctrl: true, alt: true }, run: (event: KeyboardEvent) => { const context = useEditingContextStore.getState(); const arr = useArrangementStore.getState().arrangement; if (!arr) return true; const selectedIds = context.viewports.arrangement.selection.clipIds; const located = arr.tracks.flatMap((track, trackIndex) => track.clips.filter((clip) => clip.id).map((clip) => ({ clip, trackIndex }))); const current = located.find((item) => item.clip.id === selectedIds.at(-1)) ?? located[0]; if (!current) return true; let target = current; if (axis === 'horizontal') { const same = located.filter((item) => item.trackIndex === current.trackIndex).sort((a, b) => a.clip.startTick - b.clip.startTick); const index = same.indexOf(current); target = same[Math.max(0, Math.min(same.length - 1, index + direction))] ?? current; } else { const nextTrack = current.trackIndex + direction; target = located.filter((item) => item.trackIndex === nextTrack).sort((a, b) => Math.abs(a.clip.startTick - current.clip.startTick) - Math.abs(b.clip.startTick - current.clip.startTick))[0] ?? current; } const nextId = target.clip.id!; context.setSelection('arrangement', { clipIds: event.shiftKey ? [...new Set([...selectedIds, nextId])] : [nextId] }); return true; } })),
        ],
    }), []));

    useEffect(() => () => abortOwnedPointerGestures(), []);

    // Always a screen more than there is to see: time does not end where the last clip does.
    const contentWidth = Math.max(lengthTicks * viewport.pxPerTick, view.left + STRETCH_PX + field) + field;
    const loop = (arrangement.locations ?? []).find((location) => location.kind === 'loop');
    const punch = (arrangement.locations ?? []).find((location) => location.kind === 'punch');
    const fieldHeight = Math.max(0, view.height - ruler);
    const ownHeights = useMemo(() => new Map(arrangement.tracks.map((track) => [track.id ?? track.ref, laneFor(track, arrangement.sources, arrangement.ppq ?? DEFAULT_PPQ, LANE_HEIGHT)])), [arrangement]);
    const closedHeight = (trackId: string) => laneHeights[trackId] ?? ownHeights.get(trackId) ?? LANE_HEIGHT;
    /** The lane of the clip one is inside of takes the room there is, with a little of the track above it left. */
    const openHeight = Math.min(560, Math.max(180, fieldHeight - (fieldHeight > 300 ? ABOVE_OPEN : 0)));
    const laneHeight = (trackId: string) => {
        const closed = closedHeight(trackId);
        return closed + Math.max(0, openHeight - closed) * (openClips[trackId]?.at ?? 0);
    };
    /** What lies open under a lane: its line, and its takes. */
    const takesHeight = useMemo(() => new Map(arrangement.tracks.flatMap((track) => (takesByTrack[track.id ?? track.ref] ? [[track.id ?? track.ref, takeRows(arrangement, track).length * TAKE_HEIGHT]] : []))), [arrangement, takesByTrack]);
    const heightUnder = (trackId: string) => (automationLaneByTrack[trackId] ? AUTOMATION_LANE_HEIGHT : 0) + (takesHeight.get(trackId) ?? 0);
    const trackIds = useMemo(() => arrangement.tracks.map((track) => track.id ?? track.ref), [arrangement.tracks]);
    /** How much of each lane is in sight, those of a folded group not at all. */
    const shown = useMemo(() => trackIds.map((trackId) => inSight(arrangement.tracks, trackId, folds)), [arrangement.tracks, trackIds, folds]);
    const heights = useMemo(
        () => trackIds.map((trackId, at) => ((laneHeights[trackId] ?? ownHeights.get(trackId) ?? LANE_HEIGHT) + Math.max(0, openHeight - (laneHeights[trackId] ?? ownHeights.get(trackId) ?? LANE_HEIGHT)) * (openClips[trackId]?.at ?? 0) + (automationLaneByTrack[trackId] ? AUTOMATION_LANE_HEIGHT : 0) + (takesHeight.get(trackId) ?? 0)) * shown[at]!),
        [trackIds, laneHeights, ownHeights, openHeight, openClips, automationLaneByTrack, takesHeight, shown],
    );
    const precomputedOffsets = useMemo(() => {
        const result = new Array<number>(heights.length + 1);
        result[0] = 0;
        for (let i = 0; i < heights.length; i++) result[i + 1] = result[i]! + heights[i]!;
        return result;
    }, [heights]);
    const anySolo = useMemo(() => arrangement.tracks.some((track) => track.solo === true), [arrangement.tracks]);
    useClipFlight({
        arrangement: today, field, glideTo,
        topOf: (trackId) => trackIds.slice(0, trackIds.indexOf(trackId)).reduce((top, id, at) => top + (closedHeight(id) + heightUnder(id)) * shown[at]!, 0),
    });
    const entered = inside && song?.tracks.flatMap((track) => track.clips).find((clip) => clip.id === inside.clipId);
    const around = Math.max(LANES_AROUND, view.height);
    const virtual = virtualizationWindow(
        heights, { ...view, top: view.top - around, height: view.height + LANES_STEP + 2 * around }, viewport.pxPerTick, headerWidth, ruler, precomputedOffsets,
    );
    const pinnedTrackIndices = dragActive ? arrangement.tracks.map((track, index) => track.clips.some((clip) => clip.id && activeClipDragIds.includes(clip.id)) ? index : -1).filter((index) => index >= 0) : [];
    const { offsets, visibleStartTick, visibleEndTick } = virtual;
    const drawnFor = ({ from, to }: { from: number; to: number }): Drawn => ({ pxPerTick: viewport.pxPerTick, visibleStartTick: from / viewport.pxPerTick, visibleEndTick: to / viewport.pxPerTick });
    // With more on both sides than is seen, so that a clip is there before it is scrolled to.
    const wide = drawnFor(stretchInSight(view.left - STRETCH_PX, field + 2 * STRETCH_PX));
    // While it is zoomed every clip is drawn again for each step: only those in sight, and the lanes that cannot be seen once it holds still.
    const settled = useSettled(wide);
    const closed = settled.pxPerTick === viewport.pxPerTick ? wide : drawnFor(stretchInSight(view.left, field + STRETCH_PX));
    const seen = virtualizationWindow(heights, { ...view, height: view.height + LANES_STEP }, viewport.pxPerTick, headerWidth, ruler, precomputedOffsets);
    // A card chosen on the canvas has its lane in sight.
    const chosenCard = useGraphStore((state) => (state.selectedNodeIds.size === 1 ? [...state.selectedNodeIds][0] : undefined));
    const showLane = useRef((_card: string) => {});
    useEffect(() => {
        showLane.current = (card) => {
            const scroll = scrollRef.current;
            const at = arrangement.tracks.findIndex((track) => cardsOfTrack(track).includes(card));
            if (!scroll || at < 0) return;
            const top = Math.min(offsets[at]!, Math.max(scroll.scrollTop, offsets[at + 1]! - fieldHeight));
            if (top !== scroll.scrollTop) scroll.scrollTo({ top, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
        };
    });
    useEffect(() => { if (chosenCard) showLane.current(chosenCard); }, [chosenCard]);
    // What is played is seen where it goes, which is behind what is there already, and once it is kept, where it went.
    useEffect(() => useInk.subscribe(({ phrases }, before) => {
        const { arrangement: song, isPlaying } = useArrangementStore.getState();
        if (phrases === before.phrases || (isPlaying && useEditingContextStore.getState().followPlayhead)) return;
        const last = phrases.at(-1);
        const wet = last && !last.along && !last.kept && last.id !== before.phrases.at(-1)?.id ? last : undefined;
        const phrase = wet ?? phrases.find(({ id, kept, lies }) => kept && lies && before.phrases.some((one) => one.id === id && !one.kept));
        if (!phrase) return;
        const track = song?.tracks.find((one) => cardsOfTrack(one).includes(phrase.on));
        live.current.bringIntoSight([wet ? phraseLies(wet, track, timebase(song ?? { tempoBpm: 120 })) : phrase.lies!]);
        showLane.current(phrase.on);
    }), []);
    const { timeRange } = viewport.selection;
    /** The lanes the chosen time is in, first and last of each stretch of them. */
    const rangeLanes = trackIds.reduce<[number, number][]>((runs, id, at) => {
        if (!timeRange || !tracksOfLanes(arrangement.tracks, [id]).every((one) => timeRange.trackIds.includes(one))) return runs;
        const run = runs.at(-1);
        if (run?.[1] === at - 1) run[1] = at; else runs.push([at, at]);
        return runs;
    }, []);
    const sounds = useSoundDrop({ arrangement, offsets, pxPerTick: viewport.pxPerTick, headerWidth, ruler });
    const lanesEnd = sounds.topOf(trackIds.length) + more.reduce((height, { lane }) => height + waitingHeight(lane), 0);
    // Lines through time run to the bottom of the dock, past the last track.
    const lineHeight = Math.max(lanesEnd, view.top + LANES_STEP + fieldHeight);
    // Where the lanes end in the grid, which stays while they go up and down over it.
    const gridRef = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const end = () => gridRef.current?.style.setProperty('--lanes-end', `${Math.max(0, lanesEnd - place.top)}px`);
        end();
        return registerScrollWriter(end);
    }, [place, lanesEnd]);
    const hasClips = arrangement.tracks.some((track) => track.clips.length > 0);
    const topLane = pinnedTrackIndices.length ? Math.min(virtual.firstLane, ...pinnedTrackIndices) : virtual.firstLane;
    const lastLane = pinnedTrackIndices.length ? Math.max(virtual.lastLane, ...pinnedTrackIndices.map((index) => index + 1)) : virtual.lastLane;

    return (
        <div ref={follow} className="arrangement-surface song-interior" data-surface-root="arrangement" data-keymap-surface="arrangement" data-song-node={songNodeId ?? 'song'} data-tool={viewport.tool} data-several={viewport.selection.clipIds.length > 1 || undefined} tabIndex={-1} role="region" aria-label="Arrangement" {...rightButton} hidden={!visible} inert={!active ? true : undefined} aria-hidden={!active} style={{ '--arrangement-header-width': `${headerWidth}px`, '--arrangement-ruler-height': `${ruler}px`, '--arrangement-field-width': `${field}px` } as CSSProperties}>
            <TimelineNotices />
            <div className="arrangement-header-resize" role="separator" aria-orientation="vertical" aria-label="Resize track headers" tabIndex={0} style={{ left: headerWidth }} onPointerDown={(event) => { if (event.button !== 0) return; const startX = event.clientX; const before = headerWidth; const cleanup = ownPointerGesture(event.pointerId, { move(move) { useTrackLaneViewStore.getState().setHeaderWidth(before + move.clientX - startX); }, commit() { cleanup(); }, abort() { useTrackLaneViewStore.getState().setHeaderWidth(before); cleanup(); } }); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ } }} />
            <div
                className="arrangement-scroll" id="arrangement-field"
                ref={scrollRef}
                onScroll={onScroll}
                {...sounds.hands}
            >
                <div
                    className="arrangement-timeline-content"
                    onMouseOver={({ currentTarget, target }) => { currentTarget.toggleAttribute('data-on-level', (target as Element).closest('.arrangement-marked__level') !== null); }}
                    onMouseLeave={({ currentTarget }) => { currentTarget.removeAttribute('data-on-level'); }}
                    style={{ width: headerWidth + contentWidth, minHeight: `max(100%, ${ruler + lanesEnd + view.height * 0.4}px)` }}
                    onDoubleClick={(event) => {
                        if (askOnOpenGround(event)) return;
                        // The press took the pointer, so the event names the whole field: what is under it is asked.
                        const under = document.elementFromPoint(event.clientX, event.clientY);
                        const { timeRange } = viewport.selection;
                        // On the line of a marked part that was turned up or down: back to 0 dB.
                        if (song && timeRange && under?.closest('.arrangement-marked__level')) {
                            const verbs = levelled(song, timeRange, () => 1);
                            if (verbs.length) useArrangementStore.getState().apply(verbs);
                            return;
                        }
                        const trackId = under?.closest('.arrangement-clip, .piano-roll') ? undefined : under?.closest('.arrangement-lane')?.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
                        // The first press of the two may have left a clip, whose lane is still closing.
                        if (!song || !trackId || Object.keys(openClips).length) return;
                        if (isGroup(song.tracks, trackId)) { pointBack(); return fold(trackId); }
                        if (hearsOthers(song.tracks, trackId)) return;
                        clipInBar(song, trackId, (event.clientX - event.currentTarget.getBoundingClientRect().left - headerWidth) / viewport.pxPerTick);
                    }}
                    onPointerDown={(event) => {
                        useEditingContextStore.setState({ followPlayhead: false });
                        // The lane's own ground, and nothing else: a clip and the notes in an open one have hands of their own.
                        // But for the upper part of a clip: a hand there marks time, as it does beside it.
                        const time = (event.target as HTMLElement).closest('.arrangement-clip__time')?.closest<HTMLElement>('[data-clip-id]');
                        if (event.button !== 0 || !(event.target as HTMLElement).closest('.arrangement-lane') || (!time && (event.target as HTMLElement).closest('.arrangement-clip, .piano-roll'))) return;
                        if (inside) return useTrackLaneViewStore.getState().leaveClip();
                        const paper = event.currentTarget;
                        /** Where a hand is on the paper, however far it has gone along since the press. */
                        const placeOf = (at: Pick<PointerEvent, 'clientX' | 'clientY' | 'shiftKey'>) => {
                            const box = paper.getBoundingClientRect();
                            return { x: at.clientX - box.left, y: at.clientY - box.top, fine: at.shiftKey };
                        };
                        const from = placeOf(event);
                        const lane = (event.target as HTMLElement).closest<HTMLElement>('.arrangement-lane')!;
                        const trackId = lane.closest<HTMLElement>('[data-track-id]')?.dataset.trackId ?? '';
                        const context = useEditingContextStore.getState();
                        const { timeRange: before, clipIds: had } = context.viewports.arrangement.selection;
                        const anchors = arrangement.tracks.flatMap((track) => track.clips.flatMap((clip) => [clip.startTick, clip.startTick + clip.lengthTick])).concat((arrangement.locations ?? []).flatMap((location) => [location.startTick, ...(location.endTick == null ? [] : [location.endTick])])).concat(before ? [before.fromTick, before.toTick] : []);
                        /** Where a stretch ends: snapped, but where the hand is when snapping would shut it on its own start. */
                        const tickAt = (x: number, start?: number) => {
                            const rawTick = Math.max(0, (x - headerWidth) / viewport.pxPerTick);
                            const result = snapTimeline({ rawTick, ...gridAt(tb, context.gridUnit, rawTick, viewport.pxPerTick), anchorTicks: anchors, pxPerTick: viewport.pxPerTick, mode: context.snapMode, target: context.snapTarget });
                            const shut = result.tick === start;
                            context.setSnapIndicatorTick(shut ? null : result.indicatorTick);
                            return shut ? Math.round(rawTick) : result.tick;
                        };
                        const tick = tickAt(from.x);
                        /** One drag from here: `show` what it makes so far, and `end` it, kept or not. */
                        const drag = (show: (at: { x: number; y: number; fine: boolean }) => void, end: (kept: boolean) => void) => {
                            const finish = (kept: boolean) => { release(); context.setSnapIndicatorTick(null); end(kept); };
                            const release = ownPointerGesture(event.pointerId, {
                                move: (native) => show(placeOf(native)),
                                commit: (native) => { show(placeOf(native)); finish(true); },
                                abort: () => finish(false),
                            }, 'arrangement', scrollAtEdge(event, 'xy'));
                            try { (time ?? paper).setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
                        };
                        if (context.viewports.arrangement.tool === 'draw') {
                            if (event.detail > 1 || hearsOthers(arrangement.tracks, trackId)) return;
                            const { top, height } = lane.getBoundingClientRect();
                            const y = top - paper.getBoundingClientRect().top;
                            const oneBar = meterAt(tb, tick).ticksPerBar;
                            let [startTick, lengthTick] = [tick, oneBar];
                            const show = (x: number) => {
                                const dragged = Math.abs(x - from.x) >= POINTER_DRAG_THRESHOLD_PX;
                                const endTick = dragged ? tickAt(x, tick) : tick + oneBar;
                                [startTick, lengthTick] = [Math.min(tick, endTick), Math.max(1, Math.abs(endTick - tick))];
                                setDrawGhost({ x: headerWidth + startTick * viewport.pxPerTick, y, width: Math.max(2, lengthTick * viewport.pxPerTick), height });
                            };
                            show(from.x);
                            drag(({ x }) => show(x), (kept) => {
                                setDrawGhost(null);
                                if (!kept) return;
                                const result = createClip(useArrangementStore.getState().arrangement!, trackId, startTick, lengthTick, useArrangementStore.getState().mintId);
                                useArrangementStore.getState().apply(result.verbs);
                                context.setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] });
                            });
                            return;
                        }
                        const marked = (event.target as HTMLElement).closest('.arrangement-marked');
                        const line = (event.target as HTMLElement).closest<HTMLElement>('.arrangement-marked__level');
                        if (line && before) return pullMarkedLevel({ song: arrangement, marked: before, gain: Number(line.dataset.gain), height: Number(line.dataset.height), from, drag, pulling: (on) => paper.toggleAttribute('data-pulls-level', on) });
                        if (marked && before && !event.shiftKey) {
                            const under = document.elementsFromPoint(event.clientX, event.clientY).flatMap((one) => one.closest<HTMLElement>('[data-clip-id]')?.dataset.clipId ?? [])[0];
                            return holdMarked({
                                song: arrangement, marked: before, end: (event.target as HTMLElement).dataset.end as 'start' | 'end' | undefined, copy: event.altKey, from, tickAt, drag,
                                xOf: (at) => headerWidth + at * viewport.pxPerTick,
                                trackAt: (y) => trackIds.find((_, at) => shown[at]! > 0 && y >= ruler + offsets[at]! && y < ruler + offsets[at + 1]!),
                                press: () => {
                                    if (under) context.setSelection('arrangement', { clipIds: [under] }); else context.clearSelection('arrangement');
                                    pointAt(tick);
                                },
                            });
                        }
                        const primary = event.ctrlKey || event.metaKey;
                        const extend = event.shiftKey && !primary && !event.altKey;
                        const lanesIn = (box: { y: number; height: number }) => tracksOfLanes(arrangement.tracks, trackIds.filter((_, at) => shown[at]! > 0 && ruler + offsets[at]! < box.y + box.height + 1 && ruler + offsets[at + 1]! > box.y - 1));
                        context.beginSelectionOp('arrangement');
                        /** Pressed, and no more: the clip is chosen, as by a press lower down, or nothing is. */
                        const press = () => {
                            const id = time?.dataset.clipId;
                            if (id) context.setSelection('arrangement', { clipIds: had.includes(id) ? had : [id] }); else context.clearSelection('arrangement');
                        };
                        if (time && !extend) press();
                        drag((at) => {
                            const box = boxBetween(from, at);
                            const dragged = Math.hypot(box.width, box.height) >= POINTER_DRAG_THRESHOLD_PX;
                            if (!dragged && !extend) return press();
                            const lanes = lanesIn(box);
                            if (event.altKey) {
                                // With Alt, the clips under a frame.
                                setMarquee(box);
                                const [fromTick, toTick] = [box.x, box.x + box.width].map((x) => (x - headerWidth) / viewport.pxPerTick) as [number, number];
                                const clips = arrangement.tracks.filter((track) => lanes.includes(track.id ?? track.ref)).flatMap((track) => track.clips);
                                const under = clips.filter((clip) => clip.startTick < toTick && clip.startTick + clip.lengthTick > fromTick).map((clip) => clip.id!);
                                return context.setSelection('arrangement', { clipIds: [...new Set([...(event.shiftKey ? had : []), ...under])] });
                            }
                            // Without, a stretch of time in the lanes it crosses.
                            const ends = [tick, dragged ? tickAt(at.x, tick) : tick, ...(extend && before ? [before.fromTick, before.toTick] : [])];
                            const [fromTick, toTick] = [Math.min(...ends), Math.max(...ends)];
                            if (toTick > fromTick) context.setSelection('arrangement', { timeRange: { fromTick, toTick, trackIds: [...new Set([...(extend && before ? before.trackIds : []), ...lanes])] } });
                        }, (kept) => {
                            setMarquee(null);
                            if (!kept) return context.abortSelectionOp('arrangement');
                            context.commitSelectionOp('arrangement');
                            if (!event.altKey) pointAt(useEditingContextStore.getState().viewports.arrangement.selection.timeRange?.fromTick ?? tick);
                        });
                    }}
                >
                    <RulerStack
                        fieldWidth={field} contentWidth={contentWidth} scrollLeft={view.left} scrollRef={scrollRef} pxPerTick={viewport.pxPerTick}
                        timebase={tb} tempos={arrangement.tempos} gridUnit={gridUnit} snapOn={snapMode === 'magnetic'}
                        sections={sections} songEnd={lengthTicks} loop={loop} punch={punch}
                        onZoom={zoomBy} onFit={fitAll} onUnrolled={onUnrolled} onOpening={setOpening}
                        corner={<>
                            <HandMarks />
                            {hasClips && <ShareButton />}
                            {hasClips && <MasterButton />}
                            {hasClips && <Hint {...HINTS.exportSong}><button type="button" className="arrangement-corner__button" aria-label="Export song" {...exporting}><IconDownload size={15} /></button></Hint>}
                        </>}
                    />
                    <div ref={gridRef} className="arrangement-grid-anchor" style={{ width: field + STRETCH_PX, height: fieldHeight, marginBottom: -fieldHeight, transform: `translate3d(${view.left}px,0,0)` }}>
                        <GridLayer width={field + STRETCH_PX} height={fieldHeight} scrollLeft={view.left} pxPerTick={viewport.pxPerTick} timebase={tb} gridUnit={gridUnit} sections={sections} />
                    </div>
                    <div className={`arrangement-lanes${sounds.parting ? ' is-parting' : ''}`} role="list" aria-label="Tracks" style={{ paddingTop: sounds.topOf(topLane), height: lanesEnd }}>
                        {arrangement.tracks.slice(topLane, lastLane).map((track, offset) => shown[topLane + offset] === 0 ? null : <TrackLaneView key={track.id ?? track.ref} track={track} arrangement={arrangement} index={topLane + offset} {...(openClips[track.id ?? track.ref] ? { pxPerTick: viewport.pxPerTick, visibleStartTick, visibleEndTick } : topLane + offset >= seen.firstLane && topLane + offset < seen.lastLane ? closed : settled)} laneHeight={laneHeight(track.id ?? track.ref)} openHeight={openHeight} takesHeight={takesHeight.get(track.id ?? track.ref)} blank={isBlank} lane={isBlank ? first : undefined} soundOver={sounds.on === (track.id ?? track.ref)} gap={sounds.gaps[topLane + offset + 1]} shown={shown[topLane + offset]} anySolo={anySolo} timebase={tb} />)}
                        {more.map(({ lane, track }, at) => <TrackLaneView key={lane.instrument} track={track} arrangement={arrangement} index={arrangement.tracks.length + at} {...closed} laneHeight={waitingHeight(lane)} openHeight={openHeight} blank lane={lane} anySolo={anySolo} timebase={tb} />)}
                        <LanesToBe top={lanesEnd} />
                        {!inside && <NextLane top={lanesEnd} />}
                        <SoundGhosts ghosts={sounds.ghosts} pxPerTick={viewport.pxPerTick} barWidth={tb.ticksPerBar * viewport.pxPerTick} />
                    </div>
                </div>
            </div>
            {/*
             * THE FIELD OVERLAY PANE (spec 2.2 / 8.2). Every transient thing the
             * field draws lives in here and nowhere else, because the one rule
             * they share is not a z-index — it is a boundary: above the clips,
             * never on the chrome. See `.arrangement-field-overlay` for why the
             * stacking order cannot say that and a clip can.
             */}
            <div className="arrangement-field-overlay" data-field-overlay style={{ left: headerWidth, width: field, height: fieldHeight }}>
                <div className="arrangement-field-overlay__origin" ref={originRef}>
                    {loop?.endTick != null && <div className={`arrangement-loop-wash${loopEnabled ? ' is-on' : ''}`} aria-hidden="true" style={{ left: headerWidth + loop.startTick * viewport.pxPerTick, width: (loop.endTick - loop.startTick) * viewport.pxPerTick, height: lineHeight }} />}
                    {timeRange && rangeLanes.map(([first, last], at) => <div key={first} className="arrangement-range-selection" aria-label={at === 0 ? `Time selection ${Math.round(timeRange.fromTick)} to ${Math.round(timeRange.toTick)}` : undefined} style={{ left: headerWidth + timeRange.fromTick * viewport.pxPerTick, width: (timeRange.toTick - timeRange.fromTick) * viewport.pxPerTick, marginTop: offsets[first], height: offsets[last + 1]! - offsets[first]! }}>
                        {/* A range names itself at both edges, so it is legible without measuring. */}
                        {at === 0 && <><span>{formatBarBeat(tb, timeRange.fromTick)}</span><span>{formatBarBeat(tb, timeRange.toTick)}</span></>}
                    </div>)}
                    {opening && <Seam opening={opening} left={headerWidth} pxPerTick={viewport.pxPerTick} height={lineHeight} timebase={tb} onGone={() => setOpening(null)} />}
                    {snapIndicatorTick !== null && <div className="arrangement-snap-indicator" aria-hidden="true" style={{ transform: `translate3d(${headerWidth + snapIndicatorTick * viewport.pxPerTick}px,0,0)`, height: lineHeight }} />}
                    <PlayheadLayer pxPerTick={viewport.pxPerTick} scrollRef={scrollRef} pageWidth={field} height={lineHeight} within={entered ? { from: entered.startTick, to: entered.startTick + entered.lengthTick } : undefined} />
                    {marquee && <div className="arrangement-marquee" aria-hidden="true" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
                    {drawGhost && <div className="arrangement-clip arrangement-clip--draw" data-draw-ghost aria-hidden="true" style={{ left: drawGhost.x, top: drawGhost.y, width: drawGhost.width, height: drawGhost.height }} />}
                </div>
                <div className="arrangement-field-overlay__surface">
                    <DragGhostLayer bounds={{ left: headerWidth, top: ruler, right: headerWidth + field, bottom: ruler + fieldHeight }} />
                </div>
            </div>
            {master !== undefined && <MasterLane master={master} pxPerTick={viewport.pxPerTick} place={place} width={field} headerWidth={headerWidth} ppq={tb.ppq} />}
            {song && <SongStrip
                arrangement={arrangement} lengthTicks={lengthTicks} field={field} left={headerWidth} goTo={glideTo} showNow={showNow}
                hasClips={hasClips}
            />}
            {ring}
        </div>
    );
}
