import { useArrangementStore } from '../store/arrangementStore';
import { useClipboardStore, captureCutBuffer, pasteOffset } from '../store/clipboardStore';
import { gridTicks, useEditingContextStore } from '../store/editingContextStore';
import { deleteRange, pasteCutBuffer, splitRange } from './ops';
import { timebase } from './time';
import type { Verb } from './verbs';

export function copySelection(): boolean {
    const store = useArrangementStore.getState();
    if (!store.arrangement) return false;
    const editing = useEditingContextStore.getState();
    const { selection } = editing.viewports.arrangement;
    const buffer = captureCutBuffer(store.arrangement, selection, editing.enteredClipId ?? selection.clipIds[0]);
    if (!buffer) return false;
    useClipboardStore.getState().setBuffer(buffer);
    return true;
}

function removalVerbs(): Verb[] {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    if (!arrangement) return [];
    const editing = useEditingContextStore.getState();
    const selection = editing.viewports.arrangement.selection;
    if (selection.timeRange) return deleteRange(arrangement, selection.timeRange.fromTick, selection.timeRange.toTick, selection.timeRange.trackIds, store.mintId).verbs;
    const verbs: Verb[] = selection.clipIds.map((clipId) => ({ kind: 'removeClip', clipId }));
    verbs.push(...selection.noteIds.map((noteId) => ({ kind: 'removeNote', noteId } as const)));
    for (const track of arrangement.tracks) for (const lane of track.automation ?? []) if (lane.id) for (const point of lane.points) {
        if (selection.automationPointIds.some((id) => id === `${lane.id}:${point.tick}` || id === `${lane.id}@${point.tick}` || id === `${lane.id}/${point.tick}`)) verbs.push({ kind: 'removeAutomationPoint', laneId: lane.id, tick: point.tick });
    }
    return verbs;
}

export function cutSelection(): boolean {
    if (!copySelection()) return false;
    const verbs = removalVerbs();
    if (!verbs.length) return false;
    useArrangementStore.getState().apply(verbs);
    useEditingContextStore.getState().clearSelection('arrangement');
    useEditingContextStore.getState().beginSelectionOpHistory('arrangement');
    return true;
}

/** Delete is intentionally clipboard-preserving (BC-27). */
export function deleteSelection(): boolean {
    const verbs = removalVerbs();
    if (!verbs.length) return false;
    useArrangementStore.getState().apply(verbs);
    useEditingContextStore.getState().clearSelection('arrangement');
    useEditingContextStore.getState().beginSelectionOpHistory('arrangement');
    return true;
}

function resolveTargetTracks(): string[] {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    if (!arrangement) return [];
    const editing = useEditingContextStore.getState();
    const explicit = [...new Set(editing.viewports.arrangement.selection.trackIds)];
    if (explicit.length) return arrangement.tracks.map((track) => track.id ?? track.ref).filter((id) => explicit.includes(id));
    let base = editing.enteredTrackId;
    if (!base && editing.enteredClipId) base = arrangement.tracks.find((track) => track.clips.some((clip) => clip.id === editing.enteredClipId))?.id ?? null;
    if (!base) base = useClipboardStore.getState().buffer?.buckets[0]?.sourceTrackId ?? null;
    const index = arrangement.tracks.findIndex((track) => (track.id ?? track.ref) === base);
    return index < 0 ? [] : arrangement.tracks.slice(index).map((track) => track.id ?? track.ref);
}

/** `notes`: inside a clip, where what is pasted is notes and goes into it. */
export function paste(options: { atTick?: number; times?: number; notes?: boolean; toTrackIds?: string[] } = {}): boolean {
    const arrangementStore = useArrangementStore.getState();
    const arrangement = arrangementStore.arrangement;
    const clipboard = useClipboardStore.getState();
    if (!arrangement || !clipboard.buffer) return false;
    const editing = useEditingContextStore.getState();
    const position = Math.max(0, Math.round(options.atTick ?? arrangementStore.playheadTick));
    const count = clipboard.notePasteAttempt(position);
    const tb = timebase(arrangement);
    const grid = gridTicks(editing.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, editing.viewports.arrangement.pxPerTick, true) ?? 1;
    const spacingTick = options.notes ? Math.ceil(clipboard.buffer.durationTick / grid) * grid : clipboard.buffer.durationTick;
    const result = pasteCutBuffer(arrangement, clipboard.buffer, {
        atTick: position,
        targetTrackIds: options.toTrackIds ?? resolveTargetTracks(),
        focusedClipId: editing.enteredClipId,
        times: options.times,
        repeatOffset: pasteOffset(position, count, spacingTick, grid),
        spacingTick,
        consume: options.notes ? 'notes' : 'all',
        mint: arrangementStore.mintId,
    });
    if (!result.verbs.length) return false;
    arrangementStore.apply(result.verbs);
    const context = useEditingContextStore.getState();
    context.setSelection('arrangement', { clipIds: result.selectedClipIds ?? [], noteIds: result.selectedNoteIds ?? [] });
    context.beginSelectionOpHistory('arrangement');
    return true;
}

export function splitSelectedRange(): boolean {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    const context = useEditingContextStore.getState();
    const range = context.viewports.arrangement.selection.timeRange;
    if (!arrangement || !range) return false;
    const result = splitRange(arrangement, range.fromTick, range.toTick, range.trackIds, store.mintId);
    if (!result.verbs.length) return false;
    store.apply(result.verbs);
    return true;
}

export function loopFromSelection(): boolean {
    const store = useArrangementStore.getState();
    const range = useEditingContextStore.getState().viewports.arrangement.selection.timeRange;
    if (!store.arrangement || !range) return false;
    store.apply([{ kind: 'setLoopRange', location: { id: store.mintId('location'), name: 'Loop', kind: 'loop', startTick: range.fromTick, endTick: range.toTick } }]);
    return true;
}

/** Duplicate is deliberately clipboard-neutral (BC-29). */
export function duplicateSelectedRange(): boolean {
    const store = useArrangementStore.getState();
    const arrangement = store.arrangement;
    const context = useEditingContextStore.getState();
    const selection = context.viewports.arrangement.selection;
    const range = selection.timeRange;
    if (!arrangement || !range) return false;
    const temporary = captureCutBuffer(arrangement, selection, null);
    if (!temporary) return false;
    const result = pasteCutBuffer(arrangement, temporary, { atTick: range.toTick, targetTrackIds: range.trackIds, mint: store.mintId });
    if (!result.verbs.length) return false;
    store.apply(result.verbs);
    context.setSelection('arrangement', { clipIds: result.selectedClipIds ?? [] });
    context.beginSelectionOpHistory('arrangement');
    return true;
}
