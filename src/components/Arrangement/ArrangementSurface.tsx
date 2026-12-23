import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Hint, IconDownload, IconMixer } from '@openjammer/oj-ui';
import { useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, snapTimeline, useEditingContextStore, type GridUnit } from '../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useBindingSet } from '../../keymap/useKeymap';
import { arrangementLengthTicks, formatBarBeat, timebase } from '../../song/time';
import { buildTempoMap, sampleToTick } from '../../song/tempoMap';
import { useFollowsDock } from '../Dock/dockMotion';
import { TimelineNotices } from './TimelineNotices';
import { RulerStack } from './RulerStack';
import { rulerHeight } from './rulerHeight';
import { HandMarks } from './HandMarks';
import { GridLayer } from './GridLayer';
import { carriesSound, dropSounds } from './soundDrop';
import { TrackLaneView } from './TrackLaneView';
import { PlayheadLayer } from './PlayheadLayer';
import { useTimelineView } from './useTimelineView';
import { addMarker, createClip, deleteTime, duplicateClips, insertTime, loopRangeForEdge, nudge, splitAt } from '../../song/ops';
import { useHistoryStore } from '../../store/historyStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { useGraphStore } from '../../store/graphStore';
import { toggleTransport } from '../../core/toggleTransport';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { emptySong } from '../../song/emptySong';
import { keysOfTrack, openLanes, soundTrack } from '../../song/beginSong';
import { keepLatest, shownPhrase, useInk } from '../../song/ink';
import { useShallow } from 'zustand/react/shallow';
import { HINTS } from '../../hints';
import './ArrangementSurface.css';
import './DragGhost.css';
import './gestureHandles.css';
import { DragGhostLayer } from './DragGhost';
import { MixerDrawer } from './MixerDrawer';
import { AUTOMATION_LANE_HEIGHT } from './AutomationLaneView';
import { copySelection, cutSelection, deleteSelection, duplicateSelectedRange, loopFromSelection, paste, splitSelectedRange } from '../../song/editingActions';
import { virtualizationWindow } from './geometry';
import { abortOwnedPointerGestures, ownPointerGesture } from './pointerGestureLifetime';

function parseMusicalDuration(value: string, ticksPerBeat: number, ticksPerBar: number): number | null {
    const match = value.trim().toLowerCase().match(/^(\d+(?:\.\d+)?)\s*(bars?|beats?)?$/);
    if (!match) return null;
    const amount = Number(match[1]);
    if (!(amount > 0)) return null;
    return Math.max(1, Math.round(amount * ((match[2]?.startsWith('beat')) ? ticksPerBeat : ticksPerBar)));
}

/** An empty timeline opens on this many bars, the width of the field. */
const FIRST_BARS = 16;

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
}

export function ArrangementSurface({ active, visible = active, songNodeId }: { active: boolean; visible?: boolean; songNodeId: string | null }) {
    const song = useArrangementStore((state) => state.arrangement);
    /*
     * Before there is a song the timeline is already the one it will be: the
     * same ruler, the same grid, and the first track under the name of the
     * instrument the keys play. Nothing jumps when the first clip lands.
     */
    const connections = useGraphStore((state) => state.connections);
    const open = useMemo(() => openLanes({ nodes: useGraphStore.getState().nodes, connections }), [connections]);
    const blank = useMemo(() => emptySong(open[0]?.name, open[0]?.instrument), [open]);
    const arrangement = song ?? blank;
    /** The keyboard played into each track, and the lanes of those that play what has no track, once they were played. */
    const keysOf = (track: ArrangementTrack) => (song ? keysOfTrack(track, connections) : open[0]?.keys);
    const kept = arrangement.tracks.map(keysOf);
    const played = useInk(useShallow((state) => [...new Set(open.map((lane) => lane.keys))].filter((keys) => shownPhrase(state, [keys]))));
    const more = open.filter((lane, at) => played.includes(lane.keys) && !kept.includes(lane.keys) && open.findIndex((other) => other.keys === lane.keys) === at);
    const follow = useFollowsDock<HTMLDivElement>();
    const viewport = useEditingContextStore((state) => state.viewports.arrangement);
    const gridUnit = useEditingContextStore((state) => state.gridUnit);
    const snapMode = useEditingContextStore((state) => state.snapMode);
    const laneHeights = useTrackLaneViewStore((state) => state.laneHeights);
    const expandedPianoRolls = useTrackLaneViewStore((state) => state.expandedPianoRolls);
    const automationLaneByTrack = useTrackLaneViewStore((state) => state.automationLaneByTrack);
    const mixerOpen = useTrackLaneViewStore((state) => state.mixerOpen);
    const loopEnabled = useArrangementStore((state) => state.loopEnabled);
    const headerWidth = useTrackLaneViewStore((state) => state.headerWidth);
    const dragActive = useEditingContextStore((state) => state.dragActive);
    const activeClipDragIds = useEditingContextStore((state) => state.activeClipDragIds);
    const snapIndicatorTick = useEditingContextStore((state) => state.snapIndicatorTick);
    const tb = timebase(arrangement);
    const lengthTicks = arrangementLengthTicks(arrangement);
    const sections = (arrangement.locations ?? []).filter((location) => location.kind !== 'loop' && location.kind !== 'punch');
    const ruler = rulerHeight(sections);
    const { scrollRef, originRef, view, field, onScroll, zoomBy, zoomStep, glideTo, fit } = useTimelineView({ headerWidth, rulerHeight: ruler, ticksPerBar: tb.ticksPerBar });
    // Ref'd for the key bindings, which are registered once and not on every zoom.
    const isBlank = song === null;
    /** A sound held over the ground below the lanes, where it gets a track of its own. */
    const [soundBelow, setSoundBelow] = useState(false);
    const fitAll = () => fit(arrangement.tracks.some((track) => track.clips.length) ? lengthTicks : FIRST_BARS * tb.ticksPerBar);
    const live = useRef({ field, fitAll, glideTo, zoomStep });
    useEffect(() => { live.current = { field, fitAll, glideTo, zoomStep }; });
    useEffect(() => {
        if (isBlank) useEditingContextStore.getState().setViewport('arrangement', { leftTick: 0, pxPerTick: field / (FIRST_BARS * tb.ticksPerBar) });
    }, [isBlank, field, tb.ticksPerBar]);
    const [marquee, setMarquee] = useState<{ x: number; y: number; width: number; height: number; mode: 'object' | 'range' } | null>(null);
    const [timePrompt, setTimePrompt] = useState<'insert' | 'delete' | null>(null);
    const [timeAmount, setTimeAmount] = useState('1 bar');
    const [timeScope, setTimeScope] = useState<'selected-tracks' | 'all'>('selected-tracks');
    const [timeError, setTimeError] = useState('');
    const marqueeStart = useRef<{ x: number; y: number; clientX: number; clientY: number; pointerId: number; add: boolean; toggle: boolean; mode: 'object' | 'range'; tick: number; trackId: string; cleanup: () => void; element: HTMLElement } | null>(null);
    const drawStart = useRef<{ pointerId: number; trackId: string; startTick: number; cleanup: () => void; element: HTMLElement } | null>(null);
    const [drawGhost, setDrawGhost] = useState<{ x: number; y: number; width: number; height: number } | null>(null);
    // From the canvas too: the hands are on the notes.
    useBindingSet(useMemo(() => ({
        id: 'timeline-ink',
        scope: 'global' as const,
        entries: [{
            actionId: 'timeline.keepInk',
            guard: (event: KeyboardEvent) => visible && !event.repeat && !(event.target instanceof Element && event.target.closest('button, a, input, textarea, select, [role="button"], [role="slider"], [data-port-id]')),
            run: keepLatest,
        }],
    }), [visible]));
    useBindingSet(useMemo(() => ({
        id: 'arrangement-surface',
        scope: 'surface' as const,
        surface: 'arrangement' as const,
        entries: [
            // `inherit: true` marks the only entries an enclosing arrangement lends to a
            // focused inline piano roll: document history, transport, marker drop, and the
            // exit/Escape cascade. Everything below is surface-local on purpose — an editor
            // must never be able to split, mute or re-tool the clip it is editing.
            { actionId: 'arrangement.transport', inherit: true, guard: (event: KeyboardEvent) => !event.repeat, run: () => { toggleTransport(); return true; } },
            { actionId: 'arrangement.undo', inherit: true, run: () => { useHistoryStore.getState().undo(); return true; } },
            { actionId: 'arrangement.redo', inherit: true, run: () => { useHistoryStore.getState().redo(); return true; } },
            { actionId: 'arrangement.selectionUndo', run: () => { useEditingContextStore.getState().undoSelection('arrangement'); return true; } },
            { actionId: 'arrangement.selectionRedo', run: () => { useEditingContextStore.getState().redoSelection('arrangement'); return true; } },
            { actionId: 'arrangement.cut', run: () => { cutSelection('arrangement'); return true; } },
            { actionId: 'arrangement.copy', run: () => { copySelection('arrangement'); return true; } },
            { actionId: 'arrangement.paste', run: () => { paste({ surface: 'arrangement' }); return true; } },
            { actionId: 'arrangement.zoomToSelection', defaultBinding: { key: 'z', shift: true }, run: () => { const context = useEditingContextStore.getState(); const range = context.viewports.arrangement.selection.timeRange; const clips = useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips).filter((clip) => clip.id && context.viewports.arrangement.selection.clipIds.includes(clip.id)); const from = range?.fromTick ?? (clips?.length ? Math.min(...clips.map((clip) => clip.startTick)) : null); const to = range?.toTick ?? (clips?.length ? Math.max(...clips.map((clip) => clip.startTick + clip.lengthTick)) : null); if (from !== null && to !== null && to > from) { const pxPerTick = Math.min(1, live.current.field * 0.9 / (to - from)); live.current.glideTo({ leftTick: Math.max(0, from - live.current.field * 0.05 / pxPerTick), pxPerTick }); } return true; } },
            ...['arrangement.delete', 'arrangement.deleteBackspace'].map((actionId) => ({ actionId, run: () => { const context = useEditingContextStore.getState(); const sectionIds = context.viewports.arrangement.selection.sectionIds; if (sectionIds.length) { useArrangementStore.getState().apply(sectionIds.map((locationId) => ({ kind: 'removeLocation' as const, locationId }))); context.setSelection('arrangement', { sectionIds: [] }); } else deleteSelection('arrangement'); return true; } })),
            { actionId: 'arrangement.duplicate', run: () => { if (duplicateSelectedRange()) return true; const store = useArrangementStore.getState(); const arr = store.arrangement; const context = useEditingContextStore.getState(); if (!arr) return true; const tb = timebase(arr); const amount = gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, context.viewports.arrangement.pxPerTick, true) ?? 1; const result = duplicateClips(arr, context.viewports.arrangement.selection.clipIds, amount, store.mintId); store.apply(result.verbs); context.setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] }); return true; } },
            ...([['arrangement.nudgeLeft', -1, false], ['arrangement.nudgeRight', 1, false], ['arrangement.nudgeLeftFine', -1, true], ['arrangement.nudgeRightFine', 1, true]] as const).map(([actionId, direction, fine]) => ({ actionId, run: () => { const store = useArrangementStore.getState(); const arr = store.arrangement; const context = useEditingContextStore.getState(); if (!arr) return true; const tb = timebase(arr); const grid = gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, context.viewports.arrangement.pxPerTick, true) ?? 1; store.apply(nudge(arr, context.viewports.arrangement.selection.clipIds, fine ? Math.max(1, Math.round(grid / 16)) : grid, direction).verbs); return true; } })),
            { actionId: 'arrangement.split', run: () => { if (splitSelectedRange()) return true; const store = useArrangementStore.getState(); const arr = store.arrangement; const context = useEditingContextStore.getState(); if (!arr) return true; const editTick = store.transportPending === 'seek' && store.pendingSeekSample != null ? sampleToTick(buildTempoMap(arr), store.pendingSeekSample) : store.playheadTick; const result = splitAt(arr, context.viewports.arrangement.selection.clipIds, editTick, store.mintId); store.apply(result.verbs); context.setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] }); return true; } },
            { actionId: 'arrangement.toggleRipple', run: () => { const context = useEditingContextStore.getState(); context.setEditMode(context.editMode === 'ripple' ? 'slide' : 'ripple'); return true; } },
            { actionId: 'arrangement.escape', inherit: true, guard: () => !useEditingContextStore.getState().dragActive, run: () => { useEditingContextStore.getState().clearSelection('arrangement'); return true; } },
            { actionId: 'arrangement.openPianoRoll', run: () => {
                const store = useArrangementStore.getState();
                const arr = store.arrangement;
                const context = useEditingContextStore.getState();
                const clipId = context.viewports.arrangement.selection.clipIds[0];
                if (!arr || !clipId) return false;
                const clip = arr.tracks.flatMap((track) => track.clips).find((item) => item.id === clipId);
                if (!clip || arr.sources?.[clip.sourceId]?.kind !== 'midi') return true;
                const source = context.viewports.arrangement;
                context.setViewport('pianoroll', { pxPerTick: source.pxPerTick, leftTick: source.leftTick });
                context.setSelection('pianoroll', { clipIds: [clipId], noteIds: [] });
                useUiViewStore.getState().openPianoRoll(clipId);
                requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-surface-root="pianoroll"]')?.focus({ preventScroll: true }));
                return true;
            } },
            { actionId: 'arrangement.enter', defaultBinding: { key: 'e' }, run: () => { document.querySelector<HTMLElement>('[data-surface-root="arrangement"]')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); return true; } },
            { actionId: 'arrangement.exit', inherit: true, defaultBinding: { key: 'q' }, run: () => { useUiViewStore.getState().setDockOpen(false); return true; } },
            { actionId: 'arrangement.playFromSelection', inherit: true, defaultBinding: { key: ' ', shift: true }, guard: (event) => !event.repeat, run: () => { const store = useArrangementStore.getState(); const range = useEditingContextStore.getState().viewports.arrangement.selection.timeRange; const loop = store.arrangement?.locations?.find((location) => location.kind === 'loop'); store.seek(range?.fromTick ?? loop?.startTick ?? store.playheadTick); useEditingContextStore.setState({ followPlayhead: true }); store.play(); return true; } },
            { actionId: 'arrangement.fitSong', defaultBinding: { key: '0', ctrl: true }, run: () => { live.current.fitAll(); return true; } },
            ...([['arrangement.zoomIn', '=', 1.25], ['arrangement.zoomOut', '-', 0.8]] as const).map(([actionId, key, factor]) => ({ actionId, defaultBinding: { key }, run: () => { live.current.zoomStep(useArrangementStore.getState().currentTick(), factor); return true; } })),
            { actionId: 'arrangement.snapToggle', defaultBinding: { key: 'g', alt: true }, run: () => { useEditingContextStore.getState().toggleSnap(); return true; } },
            { actionId: 'arrangement.follow', defaultBinding: { key: 'f' }, run: () => { useEditingContextStore.setState({ followPlayhead: true }); return true; } },
            { actionId: 'arrangement.home', defaultBinding: { key: 'Home' }, run: () => { useArrangementStore.getState().seek(0); return true; } },
            { actionId: 'arrangement.end', defaultBinding: { key: 'End' }, run: () => { const arr = useArrangementStore.getState().arrangement; if (arr) useArrangementStore.getState().seek(arrangementLengthTicks(arr)); return true; } },
            { actionId: 'arrangement.selectAll', defaultBinding: { key: 'a', ctrl: true }, run: () => { const arr = useArrangementStore.getState().arrangement; if (arr) useEditingContextStore.getState().setSelection('arrangement', { clipIds: arr.tracks.flatMap((track) => track.clips.map((clip) => clip.id).filter((id): id is string => Boolean(id))) }); return true; } },
            { actionId: 'arrangement.loop', defaultBinding: { key: 'l' }, run: () => { loopFromSelection(); return true; } },
            ...([['arrangement.loopIn', 'i', 'in'], ['arrangement.loopOut', 'o', 'out']] as const).map(([actionId, key, edge]) => ({ actionId, defaultBinding: { key }, run: () => {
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
            { actionId: 'arrangement.metronome', defaultBinding: { key: 'm' }, run: () => { const store = useArrangementStore.getState(); store.setClick(!store.clickEnabled); return true; } },
            { actionId: 'arrangement.addMarker', inherit: true, defaultBinding: { key: 'm', ctrl: true }, run: () => { const store = useArrangementStore.getState(); const arr = store.arrangement; if (!arr) return false; const result = addMarker(arr, store.currentTick(), store.mintId); if (result.verbs.length) store.apply(result.verbs); return result.verbs.length > 0; } },
            { actionId: 'arrangement.muteClips', defaultBinding: { key: '0' }, run: () => { const store = useArrangementStore.getState(); const ids = new Set(useEditingContextStore.getState().viewports.arrangement.selection.clipIds); const clips = store.arrangement?.tracks.flatMap((track) => track.clips).filter((clip) => clip.id && ids.has(clip.id)); if (clips?.length) store.apply(clips.map((clip) => ({ kind: 'setClipMute' as const, clipId: clip.id!, mute: !clip.mute }))); return true; } },
            { actionId: 'arrangement.insertTime', defaultBinding: { key: 'e', ctrl: true }, run: () => { window.dispatchEvent(new CustomEvent('openjammer:time-prompt', { detail: { mode: 'insert' } })); return true; } },
            { actionId: 'arrangement.deleteTime', defaultBinding: { key: 'Backspace', ctrl: true, shift: true }, run: () => { window.dispatchEvent(new CustomEvent('openjammer:time-prompt', { detail: { mode: 'delete' } })); return true; } },
            /*
             * U11: four tools, four keys, four buttons, four behaviours. The
             * Time tool used to be a fifth entry here — a `t` binding that armed
             * a tool nothing on this surface ever read, with no button to press
             * and nothing to see. Code-value #8: it is removed, not kept.
             */
            ...([['arrangement.tool.select', 'v', 'select'], ['arrangement.tool.draw', 'b', 'draw'], ['arrangement.tool.erase', 'x', 'erase'], ['arrangement.tool.knife', 'k', 'knife']] as const).map(([actionId, key, tool]) => ({ actionId, defaultBinding: { key }, run: () => { useEditingContextStore.getState().setViewport('arrangement', { tool }); return true; } })),
            ...([['arrangement.gridCoarser', '[', -1], ['arrangement.gridFiner', ']', 1]] as const).map(([actionId, key, direction]) => ({ actionId, defaultBinding: { key }, run: () => { const units: GridUnit[] = ['none', 'bar', 'beat', '1/2', '1/4', '1/8', '1/16', '1/32']; const context = useEditingContextStore.getState(); const current = Math.max(0, units.indexOf(context.gridUnit)); context.setGridUnit(units[Math.max(0, Math.min(units.length - 1, current + direction))]!); return true; } })),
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
    const heights = arrangement.tracks.map((track) => (laneHeights[track.id ?? track.ref] ?? 72) + (automationLaneByTrack[track.id ?? track.ref] ? AUTOMATION_LANE_HEIGHT : 0));
    const virtual = virtualizationWindow(
        heights, view, viewport.pxPerTick, headerWidth, ruler,
    );
    const pinnedTrackIndices = dragActive ? arrangement.tracks.map((track, index) => track.clips.some((clip) => clip.id && activeClipDragIds.includes(clip.id)) ? index : -1).filter((index) => index >= 0) : [];
    const { offsets, visibleStartTick, visibleEndTick } = virtual;
    const lanesEnd = offsets.at(-1)! + more.length * 72;
    const fieldHeight = Math.max(0, view.height - ruler);
    // Lines through time run to the bottom of the dock, past the last track.
    const lineHeight = Math.max(lanesEnd, view.top + fieldHeight);
    const hasClips = arrangement.tracks.some((track) => track.clips.length > 0);
    /*
     * A lane with an inline roll open is a SECOND VIEWPORT on its own axis, and
     * it draws its own playhead there. The Song's line is masked out across it
     * rather than crossing it at the Song's pixels, which would put two "now"
     * markers in one box pointing at two different places (F1).
     */
    const playheadGaps = arrangement.tracks.flatMap((track, index) => {
        const trackId = track.id ?? track.ref;
        return expandedPianoRolls[trackId] ? [{ top: offsets[index]!, height: laneHeights[trackId] ?? 72 }] : [];
    });
    const firstLane = pinnedTrackIndices.length ? Math.min(virtual.firstLane, ...pinnedTrackIndices) : virtual.firstLane;
    const lastLane = pinnedTrackIndices.length ? Math.max(virtual.lastLane, ...pinnedTrackIndices.map((index) => index + 1)) : virtual.lastLane;

    return (
        <div ref={follow} className="arrangement-surface song-interior" data-surface-root="arrangement" data-keymap-surface="arrangement" data-song-node={songNodeId ?? 'song'} data-tool={viewport.tool} tabIndex={-1} role="region" aria-label="Arrangement" hidden={!visible} inert={!active ? true : undefined} aria-hidden={!active} style={{ '--arrangement-header-width': `${headerWidth}px`, '--arrangement-ruler-height': `${ruler}px`, '--arrangement-field-width': `${field}px` } as CSSProperties}>
            <TimelineNotices />
            <div className="arrangement-header-resize" role="separator" aria-orientation="vertical" aria-label="Resize track headers" tabIndex={0} style={{ left: headerWidth }} onPointerDown={(event) => { if (event.button !== 0) return; const startX = event.clientX; const before = headerWidth; const cleanup = ownPointerGesture(event.pointerId, { move(move) { useTrackLaneViewStore.getState().setHeaderWidth(before + move.clientX - startX); }, commit() { cleanup(); }, abort() { useTrackLaneViewStore.getState().setHeaderWidth(before); cleanup(); } }); try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ } }} />
            <div
                className="arrangement-scroll"
                ref={scrollRef}
                onScroll={onScroll}
                onDragOver={(event) => {
                    // A lane has taken it already, and shows so itself.
                    if (event.defaultPrevented || !carriesSound(event)) { setSoundBelow(false); return; }
                    event.preventDefault();
                    event.dataTransfer.dropEffect = 'copy';
                    setSoundBelow(true);
                }}
                onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSoundBelow(false); }}
                onDrop={(event) => {
                    setSoundBelow(false);
                    if (event.defaultPrevented || !carriesSound(event)) return;
                    const x = event.clientX - event.currentTarget.getBoundingClientRect().left + event.currentTarget.scrollLeft - headerWidth;
                    dropSounds(event, x, (name) => soundTrack(name, useArrangementStore.getState().mintId), arrangement, viewport.pxPerTick);
                }}
            >
                <div
                    className="arrangement-timeline-content"
                    style={{ width: headerWidth + contentWidth, minHeight: ruler + lanesEnd + view.height * 0.4 }}
                    onDoubleClick={(event) => {
                        // The press took the pointer, so the event names the whole field: what is under it is asked.
                        const under = document.elementFromPoint(event.clientX, event.clientY);
                        const trackId = under?.closest('.arrangement-clip, .piano-roll') ? undefined : under?.closest('.arrangement-lane')?.closest<HTMLElement>('[data-track-id]')?.dataset.trackId;
                        if (!song || !trackId) return;
                        clipInBar(song, trackId, (event.clientX - event.currentTarget.getBoundingClientRect().left - headerWidth) / viewport.pxPerTick, tb.ticksPerBar);
                    }}
                    onPointerDown={(event) => {
                        useEditingContextStore.setState({ followPlayhead: false });
                        /*
                         * The lane's own ground, and nothing else.
                         *
                         * A clip has always been excluded here — its gesture owns
                         * the press. The INLINE PIANO ROLL had not been: it renders
                         * INSIDE `.arrangement-lane` in place of the clips, and its
                         * elements are not `.arrangement-clip`, so every press on a
                         * note also started this range-select. The roll's own
                         * gesture ran first and set `noteIds`; this one finished
                         * last and overwrote the surface selection with a
                         * `timeRange` (or, on a click, cleared it) — and because
                         * every roll keyboard action begins `if
                         * (!selectedNoteIds.length) return`, transpose, velocity,
                         * nudge, duplicate and delete all went dead the moment a
                         * pointer touched a note. The FULL roll surface was never
                         * affected, which is exactly the tell (W6-E2E finding F4).
                         *
                         * An editor open in a lane owns its own pointers. Spec §9:
                         * the inline lane and the surface are the same component,
                         * and it "never gets a second interaction model".
                         */
                        if (event.button !== 0 || !(event.target as HTMLElement).closest('.arrangement-lane') || (event.target as HTMLElement).closest('.arrangement-clip, .piano-roll')) return;
                        const rect = event.currentTarget.getBoundingClientRect();
                        const lane = (event.target as HTMLElement).closest<HTMLElement>('.arrangement-lane')!;
                        const laneRect = lane.getBoundingClientRect();
                        const trackId = lane.closest<HTMLElement>('[data-track-id]')?.dataset.trackId ?? '';
                        const context = useEditingContextStore.getState();
                        const step = gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, viewport.pxPerTick);
                        const anchors = arrangement.tracks.flatMap((track) => track.clips.flatMap((clip) => [clip.startTick, clip.startTick + clip.lengthTick])).concat((arrangement.locations ?? []).flatMap((location) => [location.startTick, ...(location.endTick == null ? [] : [location.endTick])]));
                        /** Where a stretch ends: snapped, but where the hand is when snapping would shut it on its own start. */
                        const tickAt = (clientX: number, start?: number) => {
                            const rawTick = Math.max(0, (clientX - rect.left - headerWidth) / viewport.pxPerTick);
                            const result = snapTimeline({ rawTick, gridUnitTicks: step, anchorTicks: anchors, pxPerTick: viewport.pxPerTick, mode: context.snapMode, target: context.snapTarget });
                            const shut = result.tick === start;
                            context.setSnapIndicatorTick(shut ? null : result.indicatorTick);
                            return shut ? Math.round(rawTick) : result.tick;
                        };
                        const tick = tickAt(event.clientX);
                        if (context.viewports.arrangement.tool === 'draw') {
                            if (event.detail > 1) return;
                            const pointerId = event.pointerId;
                            const element = event.currentTarget;
                            const move = (nativeEvent: PointerEvent) => {
                                const start = drawStart.current;
                                if (!start) return;
                                const endTick = tickAt(nativeEvent.clientX, start.startTick);
                                setDrawGhost({ x: headerWidth + Math.min(start.startTick, endTick) * viewport.pxPerTick, y: laneRect.top - rect.top, width: Math.max(2, Math.abs(endTick - start.startTick) * viewport.pxPerTick), height: laneRect.height });
                            };
                            const finish = (nativeEvent: PointerEvent, commit: boolean) => {
                                const start = drawStart.current;
                                if (!start) return;
                                const endTick = tickAt(nativeEvent.clientX, start.startTick);
                                const dragged = Math.abs(nativeEvent.clientX - event.clientX) >= 4;
                                start.cleanup();
                                drawStart.current = null;
                                setDrawGhost(null);
                                context.setSnapIndicatorTick(null);
                                if (!commit) return;
                                const startTick = dragged ? Math.min(start.startTick, endTick) : start.startTick;
                                const lengthTick = dragged ? Math.max(1, Math.abs(endTick - start.startTick)) : tb.ticksPerBar;
                                const result = createClip(useArrangementStore.getState().arrangement!, start.trackId, startTick, lengthTick, useArrangementStore.getState().mintId);
                                useArrangementStore.getState().apply(result.verbs);
                                context.setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] });
                            };
                            drawStart.current = { pointerId, trackId, startTick: tick, element, cleanup: () => undefined };
                            drawStart.current.cleanup = ownPointerGesture(pointerId, { move, commit: (nativeEvent) => finish(nativeEvent, true), abort: (nativeEvent) => finish(nativeEvent ?? new PointerEvent('pointercancel', { pointerId }), false) }, 'arrangement');
                            setDrawGhost({ x: headerWidth + tick * viewport.pxPerTick, y: laneRect.top - rect.top, width: Math.max(2, tb.ticksPerBar * viewport.pxPerTick), height: laneRect.height });
                            try { element.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
                            return;
                        }
                        const mode = event.altKey ? 'object' : 'range';
                        const exactExtend = event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;
                        const exactToggle = (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
                        context.beginSelectionOp('arrangement');
                        const pointerId = event.pointerId;
                        const element = event.currentTarget;
                        const move = (nativeEvent: PointerEvent) => {
                            const start = marqueeStart.current;
                            if (!start) return;
                            const dx = nativeEvent.clientX - start.clientX;
                            const dy = nativeEvent.clientY - start.clientY;
                            if (Math.abs(dx) < 4 && Math.abs(dy) < 4) return;
                            if (start.mode === 'range') tickAt(nativeEvent.clientX, start.tick);
                            setMarquee({ x: Math.min(start.x, start.x + dx), y: Math.min(start.y, start.y + dy), width: Math.abs(dx), height: Math.abs(dy), mode: start.mode });
                        };
                        const finish = (nativeEvent: PointerEvent, commit: boolean) => {
                            const start = marqueeStart.current;
                            if (!start) return;
                            const dx = nativeEvent.clientX - start.clientX;
                            const dy = nativeEvent.clientY - start.clientY;
                            if (commit && start.mode === 'range') {
                            const endTick = Math.hypot(dx, dy) < 4 ? start.tick : tickAt(nativeEvent.clientX, start.tick);
                            const top = Math.min(start.clientY, nativeEvent.clientY);
                            const bottom = Math.max(start.clientY, nativeEvent.clientY);
                            const crossed = [...element.querySelectorAll<HTMLElement>('[data-track-id]')].filter((item) => { const itemRect = item.getBoundingClientRect(); return itemRect.top < bottom + 1 && itemRect.bottom > top - 1; }).map((item) => item.dataset.trackId!).filter(Boolean);
                            const trackIds = crossed.length ? [...new Set(crossed)] : [start.trackId];
                            const previous = context.viewports.arrangement.selection.timeRange;
                            const fromTick = start.add && previous ? Math.min(previous.fromTick, start.tick, endTick) : Math.min(start.tick, endTick);
                            const toTick = start.add && previous ? Math.max(previous.toTick, start.tick, endTick) : Math.max(start.tick, endTick);
                            if (toTick > fromTick) context.setSelection('arrangement', { timeRange: { fromTick, toTick, trackIds: start.add && previous ? [...new Set([...previous.trackIds, ...trackIds])] : trackIds } });
                            else if (!start.add) context.clearSelection('arrangement');
                            } else if (commit && start.mode === 'object' && Math.hypot(dx, dy) >= 4) {
                            const left = Math.min(start.clientX, nativeEvent.clientX);
                            const top = Math.min(start.clientY, nativeEvent.clientY);
                            const right = Math.max(start.clientX, nativeEvent.clientX);
                            const bottom = Math.max(start.clientY, nativeEvent.clientY);
                            const hits = [...element.querySelectorAll<HTMLElement>('[data-clip-id]')].filter((item) => { const itemRect = item.getBoundingClientRect(); return itemRect.left < right && itemRect.right > left && itemRect.top < bottom && itemRect.bottom > top; }).map((item) => item.dataset.clipId!);
                            const current = context.viewports.arrangement.selection.clipIds;
                            const clipIds = start.toggle ? [...new Set([...current.filter((id) => !hits.includes(id)), ...hits.filter((id) => !current.includes(id))])] : start.add ? [...new Set([...current, ...hits])] : hits;
                            context.setSelection('arrangement', { clipIds });
                            } else if (commit && !start.add) context.clearSelection('arrangement');
                        start.cleanup();
                        marqueeStart.current = null;
                        setMarquee(null);
                            context.setSnapIndicatorTick(null);
                            if (commit) context.commitSelectionOp('arrangement'); else context.abortSelectionOp('arrangement');
                        };
                        marqueeStart.current = { x: event.clientX - rect.left, y: event.clientY - rect.top, clientX: event.clientX, clientY: event.clientY, pointerId, add: exactExtend, toggle: exactToggle, mode, tick, trackId, cleanup: () => undefined, element };
                        marqueeStart.current.cleanup = ownPointerGesture(pointerId, { move, commit: (nativeEvent) => finish(nativeEvent, true), abort: (nativeEvent) => finish(nativeEvent ?? new PointerEvent('pointercancel', { pointerId }), false) }, 'arrangement');
                        try { element.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
                    }}
                >
                    <RulerStack
                        fieldWidth={field} contentWidth={contentWidth} scrollLeft={view.left} scrollRef={scrollRef} pxPerTick={viewport.pxPerTick}
                        ticksPerBar={tb.ticksPerBar} beatsPerBar={tb.beatsPerBar} gridUnit={gridUnit} snapOn={snapMode === 'magnetic'}
                        sections={sections} songEnd={lengthTicks} loop={loop} punch={punch}
                        onZoom={zoomBy} onFit={fitAll}
                        corner={<>
                            <HandMarks />
                            {hasClips && <>
                            <Hint {...HINTS.mixer}><button type="button" className="arrangement-corner__button" aria-label="Mixer" aria-pressed={mixerOpen} onClick={() => useTrackLaneViewStore.getState().toggleMixer()}><IconMixer size={15} /></button></Hint>
                            <Hint {...HINTS.exportSong}><button type="button" className="arrangement-corner__button" aria-label="Export song" onClick={() => window.dispatchEvent(new CustomEvent('openjammer:export-song'))}><IconDownload size={15} /></button></Hint>
                            </>}
                        </>}
                    />
                    <div className="arrangement-grid-anchor" style={{ transform: `translate3d(${view.left}px,${view.top}px,0)`, '--lanes-end': `${Math.max(0, lanesEnd - view.top)}px` } as CSSProperties}>
                        <GridLayer width={field} height={fieldHeight} scrollLeft={view.left} pxPerTick={viewport.pxPerTick} ticksPerBar={tb.ticksPerBar} beatsPerBar={tb.beatsPerBar} gridUnit={gridUnit} sections={sections} />
                    </div>
                    <div className="arrangement-lanes" role="list" aria-label="Tracks" style={{ paddingTop: offsets[firstLane], height: lanesEnd }}>
                        {arrangement.tracks.slice(firstLane, lastLane).map((track, offset) => <TrackLaneView key={track.id ?? track.ref} track={track} arrangement={arrangement} index={firstLane + offset} pxPerTick={viewport.pxPerTick} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick} blank={isBlank} lane={isBlank ? open[0] : undefined} keys={kept[firstLane + offset]} />)}
                        {more.map((lane, at) => <TrackLaneView key={lane.instrument} track={{ id: `lane:${lane.instrument}`, name: lane.name, ref: lane.instrument, clips: [] }} arrangement={arrangement} index={arrangement.tracks.length + at} pxPerTick={viewport.pxPerTick} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick} blank lane={lane} keys={lane.keys} />)}
                        {soundBelow && <div className="arrangement-lane-to-be" aria-hidden="true" style={{ left: view.left + headerWidth, width: field }} />}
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
                    {viewport.selection.timeRange && <div className="arrangement-range-selection" aria-label={`Time selection ${Math.round(viewport.selection.timeRange.fromTick)} to ${Math.round(viewport.selection.timeRange.toTick)}`} style={{ left: headerWidth + viewport.selection.timeRange.fromTick * viewport.pxPerTick, width: (viewport.selection.timeRange.toTick - viewport.selection.timeRange.fromTick) * viewport.pxPerTick, height: offsets.at(-1) }}>
                        {/* A range names itself at both edges, so it is legible without measuring. */}
                        <span>{formatBarBeat(tb, viewport.selection.timeRange.fromTick)}</span>
                        <span>{formatBarBeat(tb, viewport.selection.timeRange.toTick)}</span>
                    </div>}
                    {snapIndicatorTick !== null && <div className="arrangement-snap-indicator" aria-hidden="true" style={{ transform: `translate3d(${headerWidth + snapIndicatorTick * viewport.pxPerTick}px,0,0)`, height: lineHeight }} />}
                    <PlayheadLayer pxPerTick={viewport.pxPerTick} scrollRef={scrollRef} height={lineHeight} gaps={playheadGaps} />
                    {marquee && <div className={`arrangement-marquee${marquee.mode === 'range' ? ' is-range' : ''}`} aria-hidden="true" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
                    {drawGhost && <div className="arrangement-clip arrangement-clip--draw" data-draw-ghost aria-hidden="true" style={{ left: drawGhost.x, top: drawGhost.y, width: drawGhost.width, height: drawGhost.height }} />}
                </div>
                <div className="arrangement-field-overlay__surface">
                    <DragGhostLayer bounds={{ left: headerWidth, top: ruler, right: headerWidth + field, bottom: ruler + fieldHeight }} />
                </div>
            </div>
            {mixerOpen && song && <MixerDrawer />}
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
