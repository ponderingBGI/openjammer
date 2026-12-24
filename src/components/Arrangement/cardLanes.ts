/**
 * A card on the canvas and its lane in the timeline are one thing seen twice:
 * the card wears the colour of its lane, and what is chosen in one place shows
 * in the other. An instrument's lane is the one track it plays; a sound's card
 * is its track.
 */

import { useSyncExternalStore } from 'react';
import { songId } from '../../core/coreSongNotes';
import { firstLane, instruments, laneWithoutTrack, type OpenLane } from '../../song/beginSong';
import { playedOn, useInk, type InkState } from '../../song/ink';
import type { ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { useGraphStore } from '../../store/graphStore';
import { laneId } from '../../store/trackLaneViewStore';
import { toldApart, trackTint } from './trackTint';

type Graph = Pick<ReturnType<typeof useGraphStore.getState>, 'nodes' | 'connections'>;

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

/** The lanes of what was `played`, and of `all` the instruments there are, that no track of `tracks` plays yet, each as the track it will be. */
export function waitingLanes(tracks: readonly ArrangementTrack[], played: readonly string[], all: readonly string[] = []): { lane: OpenLane; track: ArrangementTrack }[] {
    const beside = [...tracks];
    return [...new Set([...played, ...all])].flatMap((on) => {
        // One under the same keys as another is on the lane of that, until it is played by itself.
        const lane = beside.some((track) => track.ref === on || (!played.includes(on) && track.also?.includes(on))) ? undefined : laneWithoutTrack(on);
        if (!lane) return [];
        const track = toldApart({ id: laneId(lane.instrument), name: lane.name, ref: lane.instrument, also: lane.also, clips: [] }, beside);
        beside.push(track);
        return [{ lane, track }];
    });
}

/** The instruments of the canvas, the same list for as long as it holds the same: a card that is moved changes no lane. */
const everyInstrument = (() => {
    let had: string[] = [];
    const read = once((nodes: Graph['nodes'], connections: Graph['connections']) => {
        const now = instruments({ nodes, connections });
        return (had = now.length === had.length && now.every((id, at) => id === had[at]) ? had : now);
    });
    return ({ nodes, connections }: Graph) => read(nodes, connections);
})();

/** The tracks of the song with those that wait to be some: the lanes there are. Before there is a song its first is there already. */
const lanes = once((song: readonly ArrangementTrack[] | undefined, connections: Graph['connections'], phrases: InkState['phrases'], looked: InkState['looked'], all: readonly string[]) => {
    const played = playedOn({ phrases, looked });
    const first = song?.length ? undefined : firstLane(played, { nodes: useGraphStore.getState().nodes, connections }, all);
    const tracks = first ? [{ id: laneId(first.instrument), ref: first.instrument, also: first.also, clips: [] }] : song ?? [];
    const waiting = waitingLanes(tracks, played, all);
    return waiting.length ? [...tracks, ...waiting.map(({ track }) => track)] : tracks;
});

const chosenCards = once((tracks: readonly ArrangementTrack[], trackIds: readonly string[], clipIds: readonly string[]) => new Set(
    tracks.filter((track) => trackIds.includes(idOf(track)) || track.clips.some((clip) => clip.id !== undefined && clipIds.includes(clip.id))).flatMap(cardsOfTrack),
));

const NONE: readonly ArrangementTrack[] = [];
/** The colour of the lane of a card, now. */
export const cardTint = (card: string): string | undefined => {
    const { phrases, looked } = useInk.getState();
    const graph = useGraphStore.getState();
    return tints(lanes(useArrangementStore.getState().arrangement?.tracks, graph.connections, phrases, looked, everyInstrument(graph))).get(card);
};
const isChosen = (card: string) => {
    const { trackIds, clipIds } = useEditingContextStore.getState().viewports.arrangement.selection;
    return chosenCards(useArrangementStore.getState().arrangement?.tracks ?? NONE, trackIds, clipIds).has(card);
};

const onLanes = (heard: () => void) => {
    const offs = [useArrangementStore.subscribe(heard), useGraphStore.subscribe(heard), useInk.subscribe(heard)];
    return () => offs.forEach((off) => off());
};
const onChoice = (heard: () => void) => {
    const offs = [useArrangementStore.subscribe(heard), useEditingContextStore.subscribe(heard)];
    return () => offs.forEach((off) => off());
};

/** The colour of the lane of the card `card`, if it has one, and whether that lane or a clip in it is chosen. */
export function useCardLane(card: string): { tint: string | undefined; chosen: boolean } {
    return { tint: useSyncExternalStore(onLanes, () => cardTint(card)), chosen: useSyncExternalStore(onChoice, () => isChosen(card)) };
}
