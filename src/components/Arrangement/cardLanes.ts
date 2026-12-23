/**
 * A card on the canvas and its lane in the timeline are one thing seen twice:
 * the card wears the colour of its lane, and what is chosen in one place shows
 * in the other. An instrument's lane is the one track it plays; a sound's card
 * is its track.
 */

import { useSyncExternalStore } from 'react';
import { songId } from '../../core/coreSongNotes';
import { openLanes } from '../../song/beginSong';
import type { ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { laneId } from '../../store/trackLaneViewStore';
import { trackTint } from './trackTint';

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/** The cards of a track: its own, the instrument that plays it, and those under the same keys. */
export const cardsOfTrack = (track: ArrangementTrack): string[] => [...new Set([songId(idOf(track)), track.ref, ...(track.also ?? [])])];

/** A function of values that change seldom, asked often: worked out again only when one of them is another. */
function once<In extends readonly unknown[], Out>(work: (...values: In) => Out): (...values: In) => Out {
    let had: { values: In; out: Out } | undefined;
    return (...values) => {
        if (!had || values.some((value, at) => value !== had!.values[at])) had = { values, out: work(...values) };
        return had.out;
    };
}

/** The colour of each card that has a lane. One that several tracks play has none of its own. */
const tints = once((tracks: readonly ArrangementTrack[]) => {
    const found = new Map<string, string | undefined>();
    for (const track of tracks) for (const card of cardsOfTrack(track)) found.set(card, found.has(card) ? undefined : trackTint(track));
    return found;
});

/** Before there is a song its first lane is already there, for what the keys play. */
const firstLane = once((connections: ReturnType<typeof useGraphStore.getState>['connections']): ArrangementTrack[] => {
    const [lane] = openLanes({ nodes: useGraphStore.getState().nodes, connections });
    return lane ? [{ id: laneId(lane.instrument), ref: lane.instrument, also: lane.also, clips: [] }] : [];
});

const chosenCards = once((tracks: readonly ArrangementTrack[], trackIds: readonly string[], clipIds: readonly string[]) => new Set(
    tracks.filter((track) => trackIds.includes(idOf(track)) || track.clips.some((clip) => clip.id !== undefined && clipIds.includes(clip.id))).flatMap(cardsOfTrack),
));

const NONE: readonly ArrangementTrack[] = [];
const tintOf = (card: string) => tints(useArrangementStore.getState().arrangement?.tracks ?? firstLane(useGraphStore.getState().connections)).get(card);
const isChosen = (card: string) => {
    const { trackIds, clipIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    return chosenCards(useArrangementStore.getState().arrangement?.tracks ?? NONE, trackIds, clipIds).has(card);
};

const onLanes = (heard: () => void) => {
    const offs = [useArrangementStore.subscribe(heard), useGraphStore.subscribe(heard)];
    return () => offs.forEach((off) => off());
};
const onChoice = (heard: () => void) => {
    const offs = [useArrangementStore.subscribe(heard), useEditingContextStore.subscribe(heard)];
    return () => offs.forEach((off) => off());
};

/** The colour of the lane of the card `card`, if it has one, and whether that lane or a clip in it is chosen. */
export function useCardLane(card: string): { tint: string | undefined; chosen: boolean } {
    return { tint: useSyncExternalStore(onLanes, () => tintOf(card)), chosen: useSyncExternalStore(onChoice, () => isChosen(card)) };
}
