import { useEditingContextStore, type TimeRangeSelection } from '../store/editingContextStore';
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

/** Whether the last thing the person chose is on the timeline: a card may still be chosen beside it, and "duplicate" means what they chose last. */
let onTimeline = false;
/** The same for the head of a lane. */
let onLane = false;
/** When clips, notes or a stretch of time were chosen last: of that and something played, the later one is meant. */
let at = -Infinity;
useEditingContextStore.subscribe((now, was) => {
    const { clipIds, noteIds, timeRange } = now.viewports.arrangement.selection;
    const before = was.viewports.arrangement.selection;
    const { trackIds } = now.viewports.arrangement.selection;
    if (trackIds !== before.trackIds && trackIds.length) onLane = true;
    const inSong = (clipIds !== before.clipIds && clipIds.length > 0) || (noteIds !== before.noteIds && noteIds.length > 0);
    if (inSong) onTimeline = true;
    if (inSong || (timeRange && timeRange !== before.timeRange)) at = performance.now();
});
useGraphStore.subscribe((now, was) => {
    if (now.selectedNodeIds !== was.selectedNodeIds && now.selectedNodeIds.size) onTimeline = onLane = false;
});
export const chosenInSongAt = (): number => at;
export const choseInSongLast = (): boolean => onTimeline && chosenInSong() !== undefined;

/** The one track whose head was chosen, and nothing on the canvas since: what is added goes on it. */
export function laneChosenLast(): string | undefined {
    const { trackIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    return onLane && trackIds.length === 1 ? trackIds[0] : undefined;
}
