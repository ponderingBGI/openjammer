import { nodeName } from '../engine/registry';
import { songId } from '../core/coreSongNotes';
import { CORE_KIND_KEY } from '../core/nodeKeys';
import { songClock, useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import type { GraphNode } from '../engine/types';
import { newTints } from '../components/Arrangement/trackTint';
import { emptySong } from './emptySong';
import type { Arrangement, ArrangementTrack } from './types';
import type { Verb } from './verbs';

const PLAYED = new Set(['keys.in', 'midi.in']);

/** What a keyboard plays on the canvas that has no track yet: the track it gets takes those wires (`playedInstrument`). */
export interface OpenLane {
    /** The keyboard, while it plays it. */
    keys?: string;
    instrument: string;
    /** The other instruments under the same keys: one performance is one track. */
    also: string[];
    name: string;
}

type Graph = Pick<ReturnType<typeof useGraphStore.getState>, 'nodes' | 'connections'>;

/** What is heard of the notes `node` gets: itself, or the first it leads to where it only passes them on. */
export function sounding(node: GraphNode, graph: Graph): GraphNode {
    const seen = new Set<string>();
    for (let at = node; !seen.has(at.id);) {
        seen.add(at.id);
        if (at.ports.some((port) => port.direction === 'output' && port.type === 'audio')) return at;
        const next = [...graph.connections.values()].find((wire) => wire.sourceNodeId === at.id && wire.targetPortId === 'notes');
        const to = next && graph.nodes.get(next.targetNodeId);
        if (!to) break;
        at = to;
    }
    return node;
}

/**
 * What an instrument that is hit by hand is played by: the keyboard that plays
 * it and nothing else, so that both are one performance, or else the hand on it,
 * which goes by the instrument's own id.
 */
export function playerOf(instrument: string, graph: Graph = useGraphStore.getState()): string {
    const wires = [...graph.connections.values()].filter((wire) => wire.targetPortId === 'notes');
    const from = wires.find((wire) => wire.targetNodeId === instrument)?.sourceNodeId;
    if (from === undefined || !PLAYED.has(String(graph.nodes.get(from)?.data[CORE_KIND_KEY]))) return instrument;
    return wires.some((wire) => wire.sourceNodeId === from && wire.targetNodeId !== instrument) ? instrument : from;
}

/** What the keys play on the canvas without a track, one lane for each output of a keyboard, in the order they were joined. */
export function openLanes(graph: Graph = useGraphStore.getState()): OpenLane[] {
    const lanes = new Map<string, OpenLane>();
    for (const wire of graph.connections.values()) {
        const from = graph.nodes.get(wire.sourceNodeId);
        const to = graph.nodes.get(wire.targetNodeId);
        // A track is wired at the top of the patch: what is inside a group plays there.
        if (!from || !to || from.parentId || to.parentId || wire.targetPortId !== 'notes') continue;
        if (!PLAYED.has(String((from.data as Record<string, unknown>)[CORE_KIND_KEY]))) continue;
        if (wire.track) continue;
        const output = `${from.id}.${wire.sourcePortId}`;
        const heard = sounding(to, graph);
        const name = nodeName(heard);
        const lane = lanes.get(output);
        if (!lane) lanes.set(output, { keys: from.id, instrument: heard.id, also: [], name });
        else if (![lane.instrument, ...lane.also].includes(heard.id)) {
            lane.also.push(heard.id);
            if (!lane.name.split(' + ').includes(name)) lane.name += ` + ${name}`;
        }
    }
    return [...lanes.values()];
}

/** The song there is, or a new one whose first track is the lane played (`lane`), or the first one there is. */
export function beginSong(lane: OpenLane | undefined = openLanes()[0]): Arrangement {
    const { arrangement, setArrangement, playheadTick } = useArrangementStore.getState();
    if (arrangement?.tracks.length) return arrangement;
    const fresh = emptySong(lane?.name, lane?.instrument, lane?.also);
    // Nobody opened anything: what was done before can still be undone, and the patch keeps its own time.
    setArrangement(arrangement ? { ...arrangement, tracks: fresh.tracks } : { ...fresh, ...songClock() }, { history: 'keep' });
    // It begins where the playhead was put on the empty timeline.
    if (playheadTick > 0) useArrangementStore.getState().seek(playheadTick);
    return useArrangementStore.getState().arrangement!;
}

/** Where what was played on `instrument` belongs: the track that plays it, or itself while it has none. */
export function laneOf(instrument: string): string | OpenLane | undefined {
    const tracks = useArrangementStore.getState().arrangement?.tracks ?? [];
    const track = tracks.find((item) => item.ref === instrument) ?? tracks.find((item) => item.also?.includes(instrument));
    return track ? track.id ?? track.ref : laneWithoutTrack(instrument);
}

/** The lane of an instrument no track plays, also once the keyboard has moved on from it. */
export function laneWithoutTrack(instrument: string, graph: Graph = useGraphStore.getState()): OpenLane | undefined {
    const node = graph.nodes.get(instrument);
    return openLanes(graph).find((lane) => lane.instrument === instrument) ?? (node && { instrument, also: [], name: nodeName(sounding(node, graph)) });
}

/** The instrument the keyboard `keys` plays now, through a track or not; itself when it plays none. */
export function instrumentPlayed(keys: string): string {
    const track = useArrangementStore.getState().arrangement?.tracks.find((item) => playsTrack(keys, item.id ?? item.ref));
    return track?.ref ?? openLanes().find((lane) => lane.keys === keys)?.instrument ?? keys;
}

/** Whether `keys` is one of the keyboards that play the track `trackId`. */
export function playsTrack(keys: string, trackId: string): boolean {
    const id = songId(trackId);
    return [...useGraphStore.getState().connections.values()].some((wire) => wire.track === id && wire.sourceNodeId === keys);
}

/**
 * A track for a lane: the one it is, or a new one for an instrument that has
 * none, with the verbs that make it. A song that begins here begins with the
 * lane the empty timeline showed, so that none goes away or moves up.
 */
export function laneTrack(on: string | OpenLane | undefined, mintId: (prefix: string) => string): { song: Arrangement; trackId: string; verbs: Verb[] } {
    const began = !useArrangementStore.getState().arrangement?.tracks.length;
    const song = beginSong(openLanes()[0] ?? (typeof on === 'object' ? on : undefined));
    if (on === undefined || (began && (typeof on === 'string' || song.tracks[0]!.ref === on.instrument))) return { song, trackId: song.tracks[0]!.id!, verbs: [] };
    if (typeof on === 'string') return { song, trackId: on, verbs: [] };
    const track: ArrangementTrack = { id: mintId('track'), name: on.name, ref: on.instrument, ...(on.also.length ? { also: on.also } : {}), clips: [] };
    return { song: { ...song, tracks: [...song.tracks, track] }, trackId: track.id!, verbs: [{ kind: 'addTrack', index: song.tracks.length, track }] };
}

/** Whether sounds are at home on a track: it has some, or it is one that plays no instrument. */
export function holdsSound(song: Pick<Arrangement, 'sources'>, track: ArrangementTrack): boolean {
    const kinds = track.clips.map((clip) => song.sources?.[clip.sourceId]?.kind);
    return kinds.includes('audio') || (!kinds.includes('midi') && track.ref === track.id);
}

/** A new track for each of the sounds `names`, called that, under the track `under`, or under them all. */
export function soundTracks(names: readonly string[], mintId: (prefix: string) => string, under?: string): { trackIds: string[]; verbs: Verb[] } {
    const first = !useArrangementStore.getState().arrangement?.tracks.length && !openLanes().length;
    const { tracks } = beginSong();
    const below = tracks.findIndex((track) => (track.id ?? track.ref) === under) + 1 || tracks.length;
    const tints = newTints(tracks, names.length);
    const made = names.map((name, at): { id: string; verb: Verb } => {
        // With nothing to play on the canvas, the song begins with the sound's track and no empty one above it.
        if (first && at === 0) return { id: tracks[0]!.id!, verb: { kind: 'setTrackName', trackId: tracks[0]!.id!, name } };
        const id = mintId('track');
        return { id, verb: { kind: 'addTrack', index: below + at - (first ? 1 : 0), track: { id, name, ref: id, color: tints[at], clips: [] } } };
    });
    return { trackIds: made.map(({ id }) => id), verbs: made.map(({ verb }) => verb) };
}
