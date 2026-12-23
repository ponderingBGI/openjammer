import { useEditingContextStore, type TimeRangeSelection } from '../store/editingContextStore';

/** What the person has chosen on the timeline: notes, a stretch of time, or whole clips. */
export type ChosenInSong = { noteIds: readonly string[] } | { range: TimeRangeSelection } | { clipIds: readonly string[] };

/** What is chosen there now. Notes come first: the clip they are in often stays chosen around them. */
export function chosenInSong(): ChosenInSong | undefined {
    const { noteIds, clipIds, timeRange } = useEditingContextStore.getState().viewports.arrangement.selection;
    if (noteIds.length) return { noteIds };
    if (timeRange) return { range: timeRange };
    return clipIds.length ? { clipIds } : undefined;
}
