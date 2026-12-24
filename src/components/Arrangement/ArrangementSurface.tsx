import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Hint, IconDownload } from '@openjammer/oj-ui';
import { useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, snapTimeline, useEditingContextStore, type GridUnit } from '../../store/editingContextStore';
import { laneId, LANE_HEIGHT, useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useBindingSet } from '../../keymap/useKeymap';
import { arrangementLengthTicks, formatBarBeat, timebase } from '../../song/time';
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
import { compare, useMaster } from '../../core/compare';
import { PlayheadLayer } from './PlayheadLayer';
import { useTimelineView } from './useTimelineView';
import { useTimelineRing } from './useTimelineRing';
import { ABOVE_OPEN, useClipFlight } from './useClipFlight';
import { addMarker, createClip, deleteTime, insertTime, loopRangeForEdge, nudge } from '../../song/ops';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { useGraphStore } from '../../store/graphStore';
import { toggleTransport } from '../../core/toggleTransport';
import type { Arrangement } from '../../song/types';
import { emptySong } from '../../song/emptySong';
import { instruments, laneWithoutTrack, openLanes, type OpenLane } from '../../song/beginSong';
import { prefersReducedMotion } from '../../motion/spring';
import { cardsOfTrack } from './cardLanes';
import { keepLatest, phraseLies, shownPhrase, useInk } from '../../song/ink';
import { playSong } from '../../song/playInk';
import { useShallow } from 'zustand/react/shallow';
import { HINTS } from '../../hints';
import './ArrangementSurface.css';
import './DragGhost.css';
import './gestureHandles.css';
import { DragGhostLayer } from './DragGhost';
import { AUTOMATION_LANE_HEIGHT } from './automationLine';
import { TAKE_HEIGHT } from './takeLane';
import { announce } from '../../a11y/announce';
import { takeRows } from '../../song/takes';
import { chosenSpans } from '../PianoRoll/actions';
import { boxBetween, type Box } from '../PianoRoll/geometry';
import { copySelection, cutSelection, deleteSelection, duplicateSelection, editPoint, hearTake, loopFromSelection, muteSelection, paste, splitSelectedRange, splitSelectionAt } from '../../song/editingActions';
import { virtualizationWindow } from './geometry';
import { abortOwnedPointerGestures, ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import { scrollAtEdge } from './edgeScroll';
import { isGroup } from '../../song/groups';
import { chosenGroup, fold, groupChosen, inSight, tracksOfLanes, ungroupChosen } from './groupLanes';

function parseMusicalDuration(value: string, ticksPerBeat: number, ticksPerBar: number): number | null {
    const match = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(bars?|beats?)?$/);
    if (!match) return null;
    const amount = Number(match[1]);
    if (!(amount > 0)) return null;
    return Math.max(1, Math.round(amount * ((match[2]?.startsWith('beat')) ? ticksPerBeat : ticksPerBar)));
}

/** An empty timeline opens on this many bars, the width of the field. */
const FIRST_BARS = 16;

/** How high the lane of an instrument is that has nothing to play yet. */
const WAITING_LANE_HEIGHT = 34;

/** A clip in the bar at `tick`, or in as much of it as the clips beside it leave free. */
function clipInBar(song: Arrangement, trackId: string, tick: number, ticksPerBar: number): void {
    const clips = song.tracks.find((track) => (track.id ?? track.ref) === trackId)?.clips ?? [];
    const bar = Math.floor(tick / ticksPerBar) * ticksPerBar;
    const from = Math.max(bar, ...clips.map((clip) => clip.startTick + clip.lengthTick).filter((end) => end <= tick));
    const to = Math.min(bar + ticksPerBar, ...clips.map((clip) => clip.startTick).filter((start) => start > tick));
    const store = useArrangementStore.getState();
    const made = createClip(song, trackId, from, to - from, store.mintId);
    store.apply(made.verbs);
    useEditingContextStore.getState().setSelection('arrangement', { clipIds: made.selectedClipIds ?? [] });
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
    /** A song that has no track, as one all of them were taken out of, is the empty timeline again. */
    const song = useArrangementStore((state) => (state.arrangement?.tracks.length ? state.arrangement : null));
    /*
     * Before there is a song the timeline is already the one it will be: the
     * same ruler, the same grid, and the first track under the name of the
     * instrument the keys play. Nothing jumps when the first clip lands.
     */
    const connections = useGraphStore((state) => state.connections);
    /** The instruments that were played, by the keys or by a hand on them, and have something to be kept. */
    const played = useInk(useShallow((state) => [...new Set(state.phrases.map((phrase) => phrase.on))].filter((on) => shownPhrase(state, on))));
    const all = useGraphStore(useShallow(instruments));
    const first = useMemo(() => {
        const graph = { nodes: useGraphStore.getState().nodes, connections };
        const other = played[0] ?? all[0];
        return openLanes(graph)[0] ?? (other === undefined ? undefined : laneWithoutTrack(other, graph));
    }, [connections, played, all]);
    const blank = useMemo(() => emptySong(first?.name, first?.instrument), [first]);
    const arrangement = song ?? blank;
    /** The lanes of the instruments that have no track. */
    const more = [...new Set([...played, ...all])].flatMap((on) => {
        if (arrangement.tracks.some((track) => track.ref === on || (!played.includes(on) && track.also?.includes(on))) || (!song && first?.also.includes(on))) return [];
        return laneWithoutTrack(on) ?? [];
    });
    /** They stand low, so that those of a big patch do not push the song out of sight, until something is played on them. */
    const waitingHeight = (lane: OpenLane) => (played.includes(lane.instrument) ? LANE_HEIGHT : WAITING_LANE_HEIGHT);
    const follow = useFollowsDock<HTMLDivElement>();
    const viewport = useEditingContextStore((state) => state.viewports.arrangement);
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
    const tb = timebase(arrangement);
    const lengthTicks = arrangementLengthTicks(arrangement);
    const sections = (arrangement.locations ?? []).filter((location) => location.kind !== 'loop' && location.kind !== 'punch');
    const ruler = rulerHeight(sections);
    const { scrollRef, originRef, view, field, onScroll, zoomBy, zoomStep, glideTo, fit, bringIntoSight } = useTimelineView({ headerWidth, rulerHeight: ruler, ticksPerBar: tb.ticksPerBar });
    // Ref'd for the key bindings, which are registered once and not on every zoom.
    const isBlank = song === null;
    const fitAll = () => fit(arrangement.tracks.some((track) => track.clips.length) ? lengthTicks : FIRST_BARS * tb.ticksPerBar);
    const live = useRef({ field, fitAll, glideTo, zoomStep, bringIntoSight });
    useEffect(() => { live.current = { field, fitAll, glideTo, zoomStep, bringIntoSight }; });
    useEffect(() => {
        if (isBlank) useEditingContextStore.getState().setViewport('arrangement', { leftTick: 0, pxPerTick: field / (FIRST_BARS * tb.ticksPerBar) });
    }, [isBlank, field, tb.ticksPerBar]);
    const { ring, ...rightButton } = useTimelineRing(scrollRef);
    const { clipIds, noteIds } = viewport.selection;
    /** When something was last chosen. */
    const chosenAt = useRef(-Infinity);
    // What an edit or an undo leaves chosen is seen, unless the view is on its way with the music.
    useEffect(() => {
        chosenAt.current = performance.now();
        const { followPlayhead, selectionHistoryBySurface: { arrangement: { depth } } } = useEditingContextStore.getState();
        // While a frame is being drawn the view is the hand's.
        if (!depth && !(useArrangementStore.getState().isPlaying && followPlayhead)) live.current.bringIntoSight(chosenSpans());
    }, [clipIds, noteIds]);
    const [marquee, setMarquee] = useState<Box | null>(null);
    const [timePrompt, setTimePrompt] = useState<'insert' | 'delete' | null>(null);
    const [timeAmount, setTimeAmount] = useState('1 bar');
    const [timeScope, setTimeScope] = useState<'selected-tracks' | 'all'>('selected-tracks');
    const [timeError, setTimeError] = useState('');
    const [drawGhost, setDrawGhost] = useState<Box | null>(null);
    // From the canvas too: the hands are on the notes.
    useBindingSet(useMemo(() => ({
        id: 'timeline-ink',
        scope: 'global' as const,
        entries: [{
            actionId: 'timeline.keepInk',
            guard: (event: KeyboardEvent) => visible && !event.repeat && !(event.target instanceof Element && event.target.closest('button, a, input, textarea, select, [role="button"], [role="slider"], [data-port-id]')),
            run: () => keepLatest(),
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
            { actionId: 'arrangement.transport', inherit: true, guard: (event: KeyboardEvent) => !event.repeat, run: () => { toggleTransport(); return true; } },
            { actionId: 'arrangement.undo', inherit: true, run: () => { useHistoryStore.getState().undo(); return true; } },
            { actionId: 'arrangement.redo', inherit: true, run: () => { useHistoryStore.getState().redo(); return true; } },
            { actionId: 'arrangement.selectionUndo', inherit: true, run: () => { useEditingContextStore.getState().undoSelection('arrangement'); return true; } },
            { actionId: 'arrangement.selectionRedo', inherit: true, run: () => { useEditingContextStore.getState().redoSelection('arrangement'); return true; } },
            { actionId: 'arrangement.cut', run: () => { cutSelection(); return true; } },
            { actionId: 'arrangement.copy', run: () => { copySelection(); return true; } },
            { actionId: 'arrangement.paste', run: () => { paste(); return true; } },
            { actionId: 'arrangement.zoomToSelection', defaultBinding: { key: 'z', shift: true }, run: () => { const context = useEditingContextStore.getState(); const range = context.viewports.arrangement.selection.timeRange; const clips = useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips).filter((clip) => clip.id && context.viewports.arrangement.selection.clipIds.includes(clip.id)); const from = range?.fromTick ?? (clips?.length ? Math.min(...clips.map((clip) => clip.startTick)) : null); const to = range?.toTick ?? (clips?.length ? Math.max(...clips.map((clip) => clip.startTick + clip.lengthTick)) : null); if (from !== null && to !== null && to > from) { const pxPerTick = Math.min(1, live.current.field * 0.9 / (to - from)); live.current.glideTo({ leftTick: Math.max(0, from - live.current.field * 0.05 / pxPerTick), pxPerTick }); } return true; } },
            ...['arrangement.delete', 'arrangement.deleteBackspace'].map((actionId) => ({ actionId, run: () => { const context = useEditingContextStore.getState(); const sectionIds = context.viewports.arrangement.selection.sectionIds; if (sectionIds.length) { useArrangementStore.getState().apply(sectionIds.map((locationId) => ({ kind: 'removeLocation' as const, locationId }))); context.setSelection('arrangement', { sectionIds: [] }); } else deleteSelection(); return true; } })),
            { actionId: 'arrangement.group', run: () => { groupChosen(); return true; } },
            { actionId: 'arrangement.ungroup', run: () => { ungroupChosen(); return true; } },
            { actionId: 'arrangement.duplicate', run: () => { duplicateSelection(); return true; } },
            ...([['arrangement.nudgeLeft', -1, false], ['arrangement.nudgeRight', 1, false], ['arrangement.nudgeLeftFine', -1, true], ['arrangement.nudgeRightFine', 1, true]] as const).map(([actionId, direction, fine]) => ({ actionId, run: () => { const store = useArrangementStore.getState(); const arr = store.arrangement; const context = useEditingContextStore.getState(); if (!arr) return true; const tb = timebase(arr); const grid = gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, context.viewports.arrangement.pxPerTick, true) ?? 1; store.apply(nudge(arr, context.viewports.arrangement.selection.clipIds, fine ? Math.max(1, Math.round(grid / 16)) : grid, direction).verbs); return true; } })),
            { actionId: 'arrangement.split', run: () => { if (!splitSelectedRange()) splitSelectionAt(editPoint()); return true; } },
            { actionId: 'arrangement.compare', defaultBinding: { key: 'c' }, guard: (event: KeyboardEvent) => !event.repeat, run: () => { void compare(); return true; } },
            ...([['arrangement.nextTake', 1], ['arrangement.previousTake', -1]] as const).map(([actionId, way]) => ({ actionId, guard: () => !useEditingContextStore.getState().dragActive, run: () => { const heard = hearTake(way); if (heard) announce(`Take ${heard.take} of ${heard.of}.`); return true; } })),
            { actionId: 'arrangement.toggleRipple', run: () => { const context = useEditingContextStore.getState(); context.setEditMode(context.editMode === 'ripple' ? 'slide' : 'ripple'); return true; } },
            { actionId: 'arrangement.escape', inherit: true, guard: () => !useEditingContextStore.getState().dragActive, run: () => { if (!leaveWithNothingChosen()) useEditingContextStore.getState().clearSelection('arrangement'); return true; } },
            // Of a clip that was chosen and something played, the one that came last.
            { actionId: 'arrangement.openPianoRoll', run: () => keepLatest(chosenAt.current) || foldChosen() || enterChosenClip() },
            { actionId: 'arrangement.enter', inherit: true, defaultBinding: { key: 'e' }, run: () => { if (useTrackLaneViewStore.getState().inside) useTrackLaneViewStore.getState().leaveClip(); else if (!foldChosen()) enterChosenClip(); return true; } },
            { actionId: 'arrangement.exit', inherit: true, defaultBinding: { key: 'q' }, run: () => { if (useTrackLaneViewStore.getState().inside) useTrackLaneViewStore.getState().leaveClip(); else useUiViewStore.getState().setDockOpen(false); return true; } },
            { actionId: 'arrangement.playFromSelection', inherit: true, fromCanvas: true, defaultBinding: { key: ' ', shift: true }, guard: (event) => !event.repeat, run: () => { const store = useArrangementStore.getState(); const range = useEditingContextStore.getState().viewports.arrangement.selection.timeRange; const loop = store.arrangement?.locations?.find((location) => location.kind === 'loop'); store.seek(range?.fromTick ?? loop?.startTick ?? store.playheadTick); useEditingContextStore.setState({ followPlayhead: true }); playSong(); return true; } },
            { actionId: 'arrangement.fitSong', inherit: true, defaultBinding: { key: '0', ctrl: true }, run: () => { live.current.fitAll(); return true; } },
            ...([['arrangement.zoomIn', '=', 1.25], ['arrangement.zoomOut', '-', 0.8]] as const).map(([actionId, key, factor]) => ({ actionId, inherit: true, defaultBinding: { key }, run: () => { live.current.zoomStep(useArrangementStore.getState().currentTick(), factor); return true; } })),
            { actionId: 'arrangement.snapToggle', inherit: true, defaultBinding: { key: 'g', alt: true }, run: () => { useEditingContextStore.getState().toggleSnap(); return true; } },
            { actionId: 'arrangement.follow', inherit: true, defaultBinding: { key: 'f' }, run: () => { useEditingContextStore.setState({ followPlayhead: true }); return true; } },
            { actionId: 'arrangement.home', inherit: true, fromCanvas: true, defaultBinding: { key: 'Home' }, run: () => { useArrangementStore.getState().seek(0); live.current.bringIntoSight([[0, 0]]); return true; } },
            { actionId: 'arrangement.end', inherit: true, fromCanvas: true, defaultBinding: { key: 'End' }, run: () => { const arr = useArrangementStore.getState().arrangement; if (arr) { const end = arrangementLengthTicks(arr); useArrangementStore.getState().seek(end); live.current.bringIntoSight([[end, end]]); } return true; } },
            { actionId: 'arrangement.selectAll', defaultBinding: { key: 'a', ctrl: true }, run: () => { const arr = useArrangementStore.getState().arrangement; if (arr) useEditingContextStore.getState().setSelection('arrangement', { clipIds: arr.tracks.flatMap((track) => track.clips.map((clip) => clip.id).filter((id): id is string => Boolean(id))) }); return true; } },
            { actionId: 'arrangement.loop', inherit: true, fromCanvas: true, defaultBinding: { key: 'l' }, run: () => loopFromSelection() || true },
            ...([['arrangement.loopIn', 'i', 'in'], ['arrangement.loopOut', 'o', 'out']] as const).map(([actionId, key, edge]) => ({ actionId, inherit: true, fromCanvas: true, defaultBinding: { key }, run: () => {
                const store = useArrangementStore.getState();
                const arr = store.arrangement;
                if (!arr) return true;
                const loop = arr.locations?.find((location) => location.kind === 'loop');
                const timing = timebase(arr);
                const context = useEditingContextStore.getState();
                const unit = gridTicks(context.gridUnit, timing.ticksPerBeat, timing.ticksPerBar, context.viewports.arrangement.pxPerTick, true) ?? timing.ticksPerBar;
                const range = loopRangeForEdge(loop, store.currentTick(), edge, unit);
                store.apply({ kind: 'setLoopRange', location: { id: loop?.id ?? store.mintId('location'), name: loop?.name ?? 'Loop', kind: 'loop', ...range } });
                return true;
            } })),
            { actionId: 'arrangement.punch', defaultBinding: { key: 'p' }, run: () => { const store = useArrangementStore.getState(); store.setPunchEnabled(!store.punchEnabled); return true; } },
            { actionId: 'arrangement.metronome', inherit: true, fromCanvas: true, defaultBinding: { key: 'm' }, run: () => { const store = useArrangementStore.getState(); store.setClick(!store.clickEnabled); return true; } },
            { actionId: 'arrangement.addMarker', inherit: true, defaultBinding: { key: 'm', ctrl: true }, run: () => { const store = useArrangementStore.getState(); const arr = store.arrangement; if (!arr) return false; const result = addMarker(arr, store.currentTick(), store.mintId); if (result.verbs.length) store.apply(result.verbs); return result.verbs.length > 0; } },
            { actionId: 'arrangement.muteClips', defaultBinding: { key: '0' }, run: () => { muteSelection(); return true; } },
            { actionId: 'arrangement.insertTime', defaultBinding: { key: 'e', ctrl: true }, run: () => { window.dispatchEvent(new CustomEvent('openjammer:time-prompt', { detail: { mode: 'insert' } })); return true; } },
            { actionId: 'arrangement.deleteTime', defaultBinding: { key: 'Backspace', ctrl: true, shift: true }, run: () => { window.dispatchEvent(new CustomEvent('openjammer:time-prompt', { detail: { mode: 'delete' } })); return true; } },
            // The same tools for clips and for notes. While letters put notes in, they are letters.
            ...([['arrangement.tool.select', 'select'], ['arrangement.tool.draw', 'draw'], ['arrangement.tool.erase', 'erase'], ['arrangement.tool.knife', 'knife']] as const).map(([actionId, tool]) => ({ actionId, inherit: true, guard: () => useEditingContextStore.getState().stepEntry.trackId === null, run: () => { useEditingContextStore.getState().setViewport('arrangement', { tool }); return true; } })),
            ...([['arrangement.gridCoarser', '[', -1], ['arrangement.gridFiner', ']', 1]] as const).map(([actionId, key, direction]) => ({ actionId, inherit: true, defaultBinding: { key }, run: () => { const units: GridUnit[] = ['none', 'bar', 'beat', '1/2', '1/4', '1/8', '1/16', '1/32']; const context = useEditingContextStore.getState(); const current = Math.max(0, units.indexOf(context.gridUnit)); context.setGridUnit(units[Math.max(0, Math.min(units.length - 1, current + direction))]!); return true; } })),
            ...([['arrangement.markerPrevious', 'ArrowLeft', -1], ['arrangement.markerNext', 'ArrowRight', 1]] as const).map(([actionId, key, direction]) => ({ actionId, defaultBinding: { key, ctrl: true }, run: () => { const store = useArrangementStore.getState(); const tick = store.currentTick(); const points = (store.arrangement?.locations ?? []).filter((item) => item.kind !== 'loop' && item.kind !== 'punch').map((item) => item.startTick).sort((a, b) => a - b); const target = direction < 0 ? points.filter((point) => point < tick).at(-1) : points.find((point) => point > tick); if (target !== undefined) store.seek(target); return true; } })),
            ...([['arrangement.nudgeBarLeft', 'ArrowLeft', -1], ['arrangement.nudgeBarRight', 'ArrowRight', 1]] as const).map(([actionId, key, direction]) => ({ actionId, defaultBinding: { key, alt: true }, run: () => { const store = useArrangementStore.getState(); const context = useEditingContextStore.getState(); if (store.arrangement) store.apply(nudge(store.arrangement, context.viewports.arrangement.selection.clipIds, timebase(store.arrangement).ticksPerBar, direction).verbs); return true; } })),
            ...([['arrangement.moveTrackUp', 'ArrowUp', -1], ['arrangement.moveTrackDown', 'ArrowDown', 1]] as const).map(([actionId, key, direction]) => ({ actionId, defaultBinding: { key }, run: () => { const store = useArrangementStore.getState(); const arr = store.arrangement; if (!arr) return true; const selected = new Set(useEditingContextStore.getState().viewports.arrangement.selection.clipIds); const verbs = arr.tracks.flatMap((track, index) => track.clips.filter((clip) => clip.id && selected.has(clip.id)).flatMap((clip) => { const target = arr.tracks[index + direction]; return target ? [{ kind: 'moveClip' as const, clipId: clip.id!, startTick: clip.startTick, trackId: target.id ?? target.ref }] : []; })); if (verbs.length) store.apply(verbs); return true; } })),
            ...([['arrangement.selectSpatialLeft', 'ArrowLeft', 'horizontal', -1], ['arrangement.selectSpatialRight', 'ArrowRight', 'horizontal', 1], ['arrangement.selectSpatialUp', 'ArrowUp', 'vertical', -1], ['arrangement.selectSpatialDown', 'ArrowDown', 'vertical', 1]] as const).map(([actionId, key, axis, direction]) => ({ actionId, defaultBinding: { key, ctrl: true, alt: true }, run: (event: KeyboardEvent) => { const context = useEditingContextStore.getState(); const arr = useArrangementStore.getState().arrangement; if (!arr) return true; const selectedIds = context.viewports.arrangement.selection.clipIds; const located = arr.tracks.flatMap((track, trackIndex) => track.clips.filter((clip) => clip.id).map((clip) => ({ clip, trackIndex }))); const current = located.find((item) => item.clip.id === selectedIds.at(-1)) ?? located[0]; if (!current) return true; let target = current; if (axis === 'horizontal') { const same = located.filter((item) => item.trackIndex === current.trackIndex).sort((a, b) => a.clip.startTick - b.clip.startTick); const index = same.indexOf(current); target = same[Math.max(0, Math.min(same.length - 1, index + direction))] ?? current; } else { const nextTrack = current.trackIndex + direction; target = located.filter((item) => item.trackIndex === nextTrack).sort((a, b) => Math.abs(a.clip.startTick - current.clip.startTick) - Math.abs(b.clip.startTick - current.clip.startTick))[0] ?? current; } const nextId = target.clip.id!; context.setSelection('arrangement', { clipIds: event.shiftKey ? [...new Set([...selectedIds, nextId])] : [nextId] }); return true; } })),
        ],
    }), []));

    useEffect(() => {
        const prompt = (event: Event) => { const mode = (event as CustomEvent<{ mode: 'insert' | 'delete' }>).detail?.mode; if (mode) { setTimePrompt(mode); setTimeError(''); } };
        const loopSelection = () => loopFromSelection();
        window.addEventListener('openjammer:time-prompt', prompt);
        window.addEventListener('openjammer:loop-from-selection', loopSelection);
        return () => { window.removeEventListener('openjammer:time-prompt', prompt); window.removeEventListener('openjammer:loop-from-selection', loopSelection); };
    }, []);

    useEffect(() => () => abortOwnedPointerGestures(), []);

    // Always a screen more than there is to see: time does not end where the last clip does.
    const contentWidth = Math.max(lengthTicks * viewport.pxPerTick, view.left + field) + field;
    const loop = (arrangement.locations ?? []).find((location) => location.kind === 'loop');
    const punch = (arrangement.locations ?? []).find((location) => location.kind === 'punch');
    const fieldHeight = Math.max(0, view.height - ruler);
    const closedHeight = (trackId: string) => laneHeights[trackId] ?? LANE_HEIGHT;
    /** The lane of the clip one is inside of takes the room there is, with a little of the track above it left. */
    const openHeight = Math.min(560, Math.max(180, fieldHeight - (fieldHeight > 300 ? ABOVE_OPEN : 0)));
    const laneHeight = (trackId: string) => {
        const closed = closedHeight(trackId);
        return closed + Math.max(0, openHeight - closed) * (openClips[trackId]?.at ?? 0);
    };
    /** What lies open under a lane: its line, and its takes. */
    const takesHeight = useMemo(() => new Map(arrangement.tracks.flatMap((track) => (takesByTrack[track.id ?? track.ref] ? [[track.id ?? track.ref, takeRows(arrangement, track).length * TAKE_HEIGHT]] : []))), [arrangement, takesByTrack]);
    const heightUnder = (trackId: string) => (automationLaneByTrack[trackId] ? AUTOMATION_LANE_HEIGHT : 0) + (takesHeight.get(trackId) ?? 0);
    const trackIds = arrangement.tracks.map((track) => track.id ?? track.ref);
    /** How much of each lane is in sight, those of a folded group not at all. */
    const shown = trackIds.map((trackId) => inSight(arrangement.tracks, trackId, folds));
    const heights = trackIds.map((trackId, at) => (laneHeight(trackId) + heightUnder(trackId)) * shown[at]!);
    useClipFlight({
        arrangement: song, field, glideTo,
        topOf: (trackId) => trackIds.slice(0, trackIds.indexOf(trackId)).reduce((top, id, at) => top + (closedHeight(id) + heightUnder(id)) * shown[at]!, 0),
    });
    const entered = inside && song?.tracks.flatMap((track) => track.clips).find((clip) => clip.id === inside.clipId);
    const virtual = virtualizationWindow(
        heights, view, viewport.pxPerTick, headerWidth, ruler,
    );
    const pinnedTrackIndices = dragActive ? arrangement.tracks.map((track, index) => track.clips.some((clip) => clip.id && activeClipDragIds.includes(clip.id)) ? index : -1).filter((index) => index >= 0) : [];
    const { offsets, visibleStartTick, visibleEndTick } = virtual;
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
        live.current.bringIntoSight([wet ? phraseLies(wet, track, song ? timebase(song).ticksPerBar : tb.ticksPerBar) : phrase.lies!]);
        showLane.current(phrase.on);
    }), [tb.ticksPerBar]);
    const { timeRange } = viewport.selection;
    /** The lanes the chosen time is in, first and last of each stretch of them. */
    const rangeLanes = trackIds.reduce<[number, number][]>((runs, id, at) => {
        if (!timeRange || !tracksOfLanes(arrangement.tracks, [id]).every((one) => timeRange.trackIds.includes(one))) return runs;
        const run = runs.at(-1);
        if (run?.[1] === at - 1) run[1] = at; else runs.push([at, at]);
        return runs;
    }, []);
    const sounds = useSoundDrop({ arrangement, offsets, pxPerTick: viewport.pxPerTick, headerWidth, ruler });
    const lanesEnd = sounds.topOf(trackIds.length) + more.reduce((height, lane) => height + waitingHeight(lane), 0);
    // Lines through time run to the bottom of the dock, past the last track.
    const lineHeight = Math.max(lanesEnd, view.top + fieldHeight);
    const hasClips = arrangement.tracks.some((track) => track.clips.length > 0);
    const firstLane = pinnedTrackIndices.length ? Math.min(virtual.firstLane, ...pinnedTrackIndices) : virtual.firstLane;
    const lastLane = pinnedTrackIndices.length ? Math.max(virtual.lastLane, ...pinnedTrackIndices.map((index) => index + 1)) : virtual.lastLane;

    return (
        <div ref={follow} className="arrangement-surface song-interior" data-surface-root="arrangement" data-keymap-surface="arrangement" data-song-node={songNodeId ?? 'song'} data-tool={viewport.tool} data-several={viewport.selection.clipIds.length > 1 || undefined} tabIndex={-1} role="region" aria-label="Arrangement" {...rightButton} hidden={!visible} inert={!active ? true : undefined} aria-hidden={!active} style={{ '--arrangement-header-width': `${headerWidth}px`, '--arrangement-ruler-height': `${ruler}px`, '--arrangement-field-width': `${field}px` } as CSSProperties}>
            <TimelineNotices />
            <div className="arrangement-header-resize" role="separator" aria-orientation="vertical" aria-label="Resize track headers" tabIndex={0} style={{ left: headerWidth }} onPointerDown={(event) => { if (event.button !== 0) return; const startX = event.clientX; const before = headerWidth; const cleanup = ownPointerGesture(event.pointerId, { move(move) { useTrackLaneViewStore.getState().setHeaderWidth(before + move.clientX - startX); }, commit() { cleanup(); }, abort() { useTrackLaneViewStore.getState().setHeaderWidth(before); cleanup(); } }); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ } }} />
            <div
                className="arrangement-scroll"
                ref={scrollRef}
                onScroll={onScroll}
                {...sounds.hands}
            >
                <div
                    className="arrangement-timeline-content"
                    style={{ width: headerWidth + contentWidth, minHeight: ruler + lanesEnd + view.height * 0.4 }}
                    onDoubleClick={(event) => {
                        // The press took the pointer, so the event names the whole field: what is under it is asked.
                        const under = document.elementFromPoint(event.clientX, event.clientY);
                        const trackId = under?.closest('.arrangement-clip, .piano-roll') ? undefined : under?.closest('.arrangement-lane')?.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
                        // The first press of the two may have left a clip, whose lane is still closing.
                        if (!song || !trackId || Object.keys(openClips).length) return;
                        if (isGroup(song.tracks, trackId)) return fold(trackId);
                        clipInBar(song, trackId, (event.clientX - event.currentTarget.getBoundingClientRect().left - headerWidth) / viewport.pxPerTick, tb.ticksPerBar);
                    }}
                    onPointerDown={(event) => {
                        useEditingContextStore.setState({ followPlayhead: false });
                        // The lane's own ground, and nothing else: a clip and the notes in an open one have hands of their own.
                        if (event.button !== 0 || !(event.target as HTMLElement).closest('.arrangement-lane') || (event.target as HTMLElement).closest('.arrangement-clip, .piano-roll')) return;
                        if (inside) return useTrackLaneViewStore.getState().leaveClip();
                        const paper = event.currentTarget;
                        /** Where a hand is on the paper, however far it has gone along since the press. */
                        const placeOf = (at: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
                            const box = paper.getBoundingClientRect();
                            return { x: at.clientX - box.left, y: at.clientY - box.top };
                        };
                        const from = placeOf(event);
                        const lane = (event.target as HTMLElement).closest<HTMLElement>('.arrangement-lane')!;
                        const trackId = lane.closest<HTMLElement>('[data-track-id]')?.dataset.trackId ?? '';
                        const context = useEditingContextStore.getState();
                        const step = gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, viewport.pxPerTick);
                        const anchors = arrangement.tracks.flatMap((track) => track.clips.flatMap((clip) => [clip.startTick, clip.startTick + clip.lengthTick])).concat((arrangement.locations ?? []).flatMap((location) => [location.startTick, ...(location.endTick == null ? [] : [location.endTick])]));
                        /** Where a stretch ends: snapped, but where the hand is when snapping would shut it on its own start. */
                        const tickAt = (x: number, start?: number) => {
                            const rawTick = Math.max(0, (x - headerWidth) / viewport.pxPerTick);
                            const result = snapTimeline({ rawTick, gridUnitTicks: step, anchorTicks: anchors, pxPerTick: viewport.pxPerTick, mode: context.snapMode, target: context.snapTarget });
                            const shut = result.tick === start;
                            context.setSnapIndicatorTick(shut ? null : result.indicatorTick);
                            return shut ? Math.round(rawTick) : result.tick;
                        };
                        const tick = tickAt(from.x);
                        /** One drag from here: `show` what it makes so far, and `end` it, kept or not. */
                        const drag = (show: (at: { x: number; y: number }) => void, end: (kept: boolean) => void) => {
                            const finish = (kept: boolean) => { release(); context.setSnapIndicatorTick(null); end(kept); };
                            const release = ownPointerGesture(event.pointerId, {
                                move: (native) => show(placeOf(native)),
                                commit: (native) => { show(placeOf(native)); finish(true); },
                                abort: () => finish(false),
                            }, 'arrangement', scrollAtEdge(event, 'xy'));
                            try { paper.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
                        };
                        if (context.viewports.arrangement.tool === 'draw') {
                            if (event.detail > 1 || isGroup(arrangement.tracks, trackId)) return;
                            const { top, height } = lane.getBoundingClientRect();
                            const y = top - paper.getBoundingClientRect().top;
                            let [startTick, lengthTick] = [tick, tb.ticksPerBar];
                            const show = (x: number) => {
                                const dragged = Math.abs(x - from.x) >= POINTER_DRAG_THRESHOLD_PX;
                                const endTick = dragged ? tickAt(x, tick) : tick + tb.ticksPerBar;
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
                        const primary = event.ctrlKey || event.metaKey;
                        const extend = event.shiftKey && !primary && !event.altKey;
                        const { timeRange: before, clipIds: had } = context.viewports.arrangement.selection;
                        const lanesIn = (box: { y: number; height: number }) => tracksOfLanes(arrangement.tracks, trackIds.filter((_, at) => shown[at]! > 0 && ruler + offsets[at]! < box.y + box.height + 1 && ruler + offsets[at + 1]! > box.y - 1));
                        context.beginSelectionOp('arrangement');
                        drag((at) => {
                            const box = boxBetween(from, at);
                            const dragged = Math.hypot(box.width, box.height) >= POINTER_DRAG_THRESHOLD_PX;
                            if (!dragged && !extend) return context.clearSelection('arrangement');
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
                            if (kept) context.commitSelectionOp('arrangement'); else context.abortSelectionOp('arrangement');
                        });
                    }}
                >
                    <RulerStack
                        fieldWidth={field} contentWidth={contentWidth} scrollLeft={view.left} scrollRef={scrollRef} pxPerTick={viewport.pxPerTick}
                        ticksPerBar={tb.ticksPerBar} beatsPerBar={tb.beatsPerBar} gridUnit={gridUnit} snapOn={snapMode === 'magnetic'}
                        sections={sections} songEnd={lengthTicks} loop={loop} punch={punch}
                        onZoom={zoomBy} onFit={fitAll}
                        corner={<>
                            <HandMarks />
                            {hasClips && <MasterButton />}
                            {hasClips && <Hint {...HINTS.exportSong}><button type="button" className="arrangement-corner__button" aria-label="Export song" onClick={() => window.dispatchEvent(new CustomEvent('openjammer:export-song'))}><IconDownload size={15} /></button></Hint>}
                        </>}
                    />
                    <div className="arrangement-grid-anchor" style={{ transform: `translate3d(${view.left}px,${view.top}px,0)`, '--lanes-end': `${Math.max(0, lanesEnd - view.top)}px` } as CSSProperties}>
                        <GridLayer width={field} height={fieldHeight} scrollLeft={view.left} pxPerTick={viewport.pxPerTick} ticksPerBar={tb.ticksPerBar} beatsPerBar={tb.beatsPerBar} gridUnit={gridUnit} sections={sections} />
                    </div>
                    <div className={`arrangement-lanes${sounds.parting ? ' is-parting' : ''}`} role="list" aria-label="Tracks" style={{ paddingTop: sounds.topOf(firstLane), height: lanesEnd }}>
                        {arrangement.tracks.slice(firstLane, lastLane).map((track, offset) => shown[firstLane + offset] === 0 ? null : <TrackLaneView key={track.id ?? track.ref} track={track} arrangement={arrangement} index={firstLane + offset} pxPerTick={viewport.pxPerTick} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick} laneHeight={laneHeight(track.id ?? track.ref)} openHeight={openHeight} takesHeight={takesHeight.get(track.id ?? track.ref)} blank={isBlank} lane={isBlank ? first : undefined} soundOver={sounds.on === (track.id ?? track.ref)} gap={sounds.gaps[firstLane + offset + 1]} shown={shown[firstLane + offset]} />)}
                        {more.map((lane, at) => <TrackLaneView key={lane.instrument} track={{ id: laneId(lane.instrument), name: lane.name, ref: lane.instrument, clips: [] }} arrangement={arrangement} index={arrangement.tracks.length + at} pxPerTick={viewport.pxPerTick} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick} laneHeight={waitingHeight(lane)} openHeight={openHeight} blank lane={lane} />)}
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
                    {snapIndicatorTick !== null && <div className="arrangement-snap-indicator" aria-hidden="true" style={{ transform: `translate3d(${headerWidth + snapIndicatorTick * viewport.pxPerTick}px,0,0)`, height: lineHeight }} />}
                    <PlayheadLayer pxPerTick={viewport.pxPerTick} scrollRef={scrollRef} pageWidth={field} height={lineHeight} within={entered ? { from: entered.startTick, to: entered.startTick + entered.lengthTick } : undefined} />
                    {marquee && <div className="arrangement-marquee" aria-hidden="true" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
                    {drawGhost && <div className="arrangement-clip arrangement-clip--draw" data-draw-ghost aria-hidden="true" style={{ left: drawGhost.x, top: drawGhost.y, width: drawGhost.width, height: drawGhost.height }} />}
                </div>
                <div className="arrangement-field-overlay__surface">
                    <DragGhostLayer bounds={{ left: headerWidth, top: ruler, right: headerWidth + field, bottom: ruler + fieldHeight }} />
                </div>
            </div>
            {master !== undefined && <MasterLane master={master} pxPerTick={viewport.pxPerTick} scrollLeft={view.left} scrollRef={scrollRef} width={field} headerWidth={headerWidth} ppq={tb.ppq} />}
            {ring}
            {timePrompt && <form className="arrangement-time-prompt" aria-label={`${timePrompt === 'insert' ? 'Insert' : 'Delete'} time`} onSubmit={(event) => {
                event.preventDefault();
                const current = useArrangementStore.getState();
                const arr = current.arrangement;
                if (!arr) return;
                const timing = timebase(arr);
                const duration = parseMusicalDuration(timeAmount, timing.ticksPerBeat, timing.ticksPerBar);
                if (!duration) { setTimeError('Use an amount like “2 bars” or “3 beats”.'); return; }
                const editing = useEditingContextStore.getState();
                const selected = editing.viewports.arrangement.selection.trackIds;
                const trackIds = timeScope === 'selected-tracks' && selected.length ? selected : arr.tracks.map((track) => track.id ?? track.ref);
                const range = editing.viewports.arrangement.selection.timeRange;
                const from = range?.fromTick ?? current.playheadTick;
                const to = range?.toTick ?? from + duration;
                current.apply(timePrompt === 'insert' ? insertTime(arr, from, duration, trackIds).verbs : deleteTime(arr, from, to, trackIds).verbs);
                setTimePrompt(null);
            }}>
                <strong>{timePrompt === 'insert' ? 'Open space' : 'Close time'}</strong>
                <label>Amount<input autoFocus value={timeAmount} onChange={(event) => setTimeAmount(event.target.value)} placeholder="1 bar" /></label>
                <label>Tracks<select value={timeScope} onChange={(event) => setTimeScope(event.target.value as typeof timeScope)}><option value="selected-tracks">Selected tracks</option><option value="all">All tracks</option></select></label>
                {timeError && <span role="alert">{timeError}</span>}
                <div><button type="button" onClick={() => setTimePrompt(null)}>Cancel</button><button type="submit">{timePrompt === 'insert' ? 'Insert' : 'Delete'}</button></div>
            </form>}
        </div>
    );
}
