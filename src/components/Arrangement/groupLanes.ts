/**
 * Groups as lanes: how far each is folded, and what a hand does to put tracks
 * together and take them apart. What a group is, is in `song/groups.ts`.
 */

import { Spring } from '../../motion/spring';
import { groupsOf, groupTracks, isGroup, membersOf, ungroupTracks } from '../../song/groups';
import { chosenClips, chosenTracks } from '../../song/editingActions';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { newTints } from './trackTint';

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;
const tracksNow = (): readonly ArrangementTrack[] => useArrangementStore.getState().arrangement?.tracks ?? [];

/** The lanes of a group on their way into one, or out of it. */
const ways = new Map<string, Spring>();

/** Whether the group `id` is folded, or on its way there. */
export const isFolded = (id: string): boolean => (ways.get(id)?.goal ?? useTrackLaneViewStore.getState().folds[id] ?? 0) === 1;

/** The lanes of the group `id` glide into one, or out of it again. */
export function fold(id: string, shut = !isFolded(id)): void {
    const view = useTrackLaneViewStore.getState();
    // The clip one is inside of does not go under with its lane.
    if (shut && view.inside && groupsOf(tracksNow(), view.inside.trackId).includes(id)) view.leaveClip();
    let way = ways.get(id);
    if (!way) {
        way = new Spring(view.folds[id] ?? 0, {
            response: 0.32,
            rest: 0.002,
            onFrame: (at) => useTrackLaneViewStore.setState(({ folds }) => ({ folds: { ...folds, [id]: at } })),
            onRest: () => ways.delete(id),
        });
        ways.set(id, way);
    }
    way.to(shut ? 1 : 0);
}

/** How much of the lane of the track `id` is in sight, 0 to 1, with the groups it is in folded as far as `folds` says. */
export const inSight = (tracks: readonly ArrangementTrack[], id: string, folds: Readonly<Record<string, number>>): number => groupsOf(tracks, id).reduce((part, group) => part * (1 - (folds[group] ?? 0)), 1);

/** The one group that is chosen, if it is one: E opens and folds it. */
export function chosenGroup(): string | undefined {
    const [only, ...more] = chosenTracks();
    return only && !more.length && !chosenClips().length && isGroup(tracksNow(), idOf(only)) ? idOf(only) : undefined;
}

/** What a group is called until someone names it: what is in it. */
function nameOf(tracks: readonly ArrangementTrack[]): string {
    const names = tracks.map((track) => track.name ?? track.ref);
    return names.length > 2 ? `${names[0]} +${names.length - 1}` : names.join(' + ');
}

/** What puts the tracks `ids` together in a new group, and that group. */
export function together(arrangement: Arrangement, ids: readonly string[]): { verbs: Verb[]; group: string } {
    const group = useArrangementStore.getState().mintId('track');
    const [color] = newTints(arrangement.tracks, 1);
    const name = nameOf(arrangement.tracks.filter((track) => ids.includes(idOf(track)) && !groupsOf(arrangement.tracks, idOf(track)).some((up) => ids.includes(up))));
    return { verbs: groupTracks(arrangement, ids, { id: group, ref: group, name, clips: [], ...(color ? { color } : {}) }), group };
}

/** The tracks that are chosen, or those the chosen clips are on. */
function chosen(): string[] {
    const tracks = chosenTracks();
    if (tracks.length) return tracks.map(idOf);
    const clips = new Set(chosenClips().map((clip) => clip.id));
    return tracksNow().filter((track) => track.clips.some((clip) => clip.id && clips.has(clip.id))).map(idOf);
}

/** Whether two tracks or more are chosen that a group can be made of. */
export const canGroup = (): boolean => {
    const { arrangement } = useArrangementStore.getState();
    return !!arrangement && groupTracks(arrangement, chosen(), { id: ' ', ref: ' ', clips: [] }).length > 0;
};

/** Put what is chosen together in a group, which is chosen then. */
export function groupChosen(): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement) return;
    const { verbs, group } = together(arrangement, chosen());
    if (!verbs.length) return;
    apply(verbs);
    useEditingContextStore.getState().setSelection('arrangement', { trackIds: [group] });
}

/** Take the chosen groups apart; what was in them is chosen then. */
export function ungroupChosen(): void {
    const { arrangement, apply } = useArrangementStore.getState();
    if (!arrangement) return;
    const verbs = ungroupTracks(arrangement, chosen());
    if (!verbs.length) return;
    apply(verbs);
    useEditingContextStore.getState().setSelection('arrangement', { trackIds: verbs.flatMap((verb) => (verb.kind === 'setTrackInto' ? [verb.trackId] : [])) });
}

/** The tracks a hand on the lanes `ids` is on: a group stands for all that is in it. */
export function tracksOfLanes(tracks: readonly ArrangementTrack[], ids: readonly string[]): string[] {
    const meant = new Set(ids.flatMap((id) => (isGroup(tracks, id) ? membersOf(tracks, id).map(idOf) : [id])));
    return tracks.map(idOf).filter((id) => meant.has(id) && !isGroup(tracks, id));
}
