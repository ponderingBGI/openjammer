import { useArrangementStore } from '../store/arrangementStore';
import { CHOSEN, useEditingContextStore, type TimeRangeSelection } from '../store/editingContextStore';
import { useGraphStore } from '../store/graphStore';
import { useTrackLaneViewStore } from '../store/trackLaneViewStore';

/** What the person has chosen on the timeline: notes, a stretch of time, or whole clips. */
export type ChosenInSong = { noteIds: readonly string[] } | { range: TimeRangeSelection } | { clipIds: readonly string[] };

/** What is chosen there now. Notes come first: the clip they are in often stays chosen around them. Else it is the clip one is inside of. */
export function chosenInSong(): ChosenInSong | undefined {
    const { noteIds, clipIds, timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    const { inside } = useTrackLaneViewStore.getState();
    if (noteIds.length) return { noteIds };
    if (timeRange) return { range: timeRange };
    if (inside) return { clipIds: [inside.clipId] };
    return clipIds.length ? { clipIds } : undefined;
}

/** When clips, notes or a stretch of time were chosen last: of that and something played, the later one is meant. */
let at = -Infinity;
export const chosenInSongAt = (): number => at;

/**
 * One thing is chosen at a time, on the canvas or on the timeline: whatever a
 * word like "remove" or "duplicate" means is the one thing that shows it. A
 * card and its lane light up together all the same (`cardLanes.ts`).
 */
useEditingContextStore.subscribe((now, was) => {
    const { selection } = now.viewports.arrangement;
    const before = was.viewports.arrangement.selection;
    if (selection === before) return;
    const anew = CHOSEN.filter((kind) => selection[kind] !== before[kind] && selection[kind].length > 0);
    const range = selection.timeRange !== null && selection.timeRange !== before.timeRange;
    if (range || anew.includes('clipIds') || anew.includes('noteIds')) at = performance.now();
    if (!range && !anew.length) return;
    const { selectedNodeIds, selectedConnectionIds, clearSelection } = useGraphStore.getState();
    if (selectedNodeIds.size || selectedConnectionIds.size) clearSelection();
});
useGraphStore.subscribe((now, was) => {
    const chose = (now.selectedNodeIds !== was.selectedNodeIds && now.selectedNodeIds.size) || (now.selectedConnectionIds !== was.selectedConnectionIds && now.selectedConnectionIds.size);
    if (!chose) return;
    const { viewports, clearSelection } = useEditingContextStore.getState();
    const { selection } = viewports.arrangement;
    if (selection.timeRange || CHOSEN.some((kind) => selection[kind].length)) clearSelection('arrangement');
});

/** The one track all of the clips `ids` lie on. */
export function trackOfClips(ids: readonly string[]): string | undefined {
    const tracks = useArrangementStore.getState().arrangement?.tracks ?? [];
    const on = tracks.filter(({ clips }) => clips.some(({ id }) => id !== undefined && ids.includes(id)));
    return on.length === 1 ? on[0]!.id ?? on[0]!.ref : undefined;
}

/** The one track that is chosen, by its head, by what is on it, or as the one whose clip one is inside of: what is added goes on it. */
export function chosenLane(): string | undefined {
    if (useGraphStore.getState().selectedNodeIds.size) return undefined;
    const { trackIds, clipIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (trackIds.length) return trackIds.length === 1 ? trackIds[0] : undefined;
    return clipIds.length ? trackOfClips(clipIds) : useTrackLaneViewStore.getState().inside?.trackId;
}

/** The whole clips that are chosen, and no head of a lane with them: what is added goes on them alone. None while one is inside of one. */
export function chosenClipIds(): readonly string[] {
    const { trackIds, clipIds, noteIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    return trackIds.length || noteIds.length || useTrackLaneViewStore.getState().inside ? [] : clipIds;
}
