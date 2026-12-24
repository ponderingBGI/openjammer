import { nodeName } from '../engine/registry';
import { songId } from '../core/coreSongNotes';
import { MACHINE } from '../core/machines';
import { AUDIO_IN_KIND, CORE_KIND_KEY } from '../core/nodeKeys';
import { songClock, useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useGraphStore } from '../store/graphStore';
import { useHistoryStore } from '../store/historyStore';
import { useUiViewStore } from '../store/uiViewStore';
import type { GraphNode } from '../engine/types';
import { newTints, toldApart } from '../components/Arrangement/trackTint';
import { emptySong } from './emptySong';
import { playedOn, useInk } from './ink';
import type { Arrangement, ArrangementTrack } from './types';
import { PADS } from '../core/kindPorts';
import type { Verb } from './verbs';

const PLAYED = new Set(['keys.in', 'midi.in']);

/** What a keyboard plays on the canvas that has no track yet: the track it gets takes those wires (`playedInstrument`). */
export interface OpenLane {
    /** The keyboard, while it plays it. */
    keys?: string;
    /** Its drum pads play it, not its keys. */
    pads?: true;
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
        if (!lane) lanes.set(output, { keys: from.id, ...(wire.sourcePortId === PADS && { pads: true }), instrument: heard.id, also: [], name });
        else if (![lane.instrument, ...lane.also].includes(heard.id)) {
            lane.also.push(heard.id);
            if (!lane.name.split(' + ').includes(name)) lane.name += ` + ${name}`;
        }
    }
    return [...lanes.values()];
}

/**
 * The instruments of the canvas, in the order they came: each has a lane, so
 * that a beat can be written for a kit that no keyboard plays. What notes come
 * to from a card, a sequencer or an arpeggiator, is played by that one.
 */
export function instruments(graph: Graph = useGraphStore.getState()): string[] {
    const played = new Set<string>();
    for (const wire of graph.connections.values()) {
        if (wire.targetPortId === 'notes' && !wire.track && !PLAYED.has(String(graph.nodes.get(wire.sourceNodeId)?.data[CORE_KIND_KEY]))) played.add(wire.targetNodeId);
    }
    return [...graph.nodes.values()].filter((node) => !node.parentId && !played.has(node.id)
        && node.ports.some((port) => port.id === 'notes' && port.direction === 'input')
        && (node.data[CORE_KIND_KEY] === MACHINE || node.ports.some((port) => port.direction === 'output' && port.type === 'audio'))
        && !node.ports.some((port) => port.direction === 'input' && port.type === 'audio')).map((node) => node.id);
}

/**
 * The first lane of the empty timeline, and of the song that begins there: of
 * what was played first, or, before anything was, of what the keys play, or of
 * the first instrument there is. So no lane moves when the keys go on to
 * another instrument.
 */
export function firstLane(played: readonly string[] = playedOn(useInk.getState()), graph: Graph = useGraphStore.getState(), all: readonly string[] = instruments(graph)): OpenLane | undefined {
    if (played[0] !== undefined) return laneWithoutTrack(played[0], graph);
    return openLanes(graph)[0] ?? (all[0] === undefined ? undefined : laneWithoutTrack(all[0], graph));
}

/** The song there is, or a new one whose first track is `lane`. */
export function beginSong(lane: OpenLane | undefined = firstLane()): Arrangement {
    const { arrangement } = useArrangementStore.getState();
    return arrangement?.tracks.length ? arrangement : begin(emptySong(lane?.name, lane?.instrument, lane?.also).tracks);
}

/** A song with these tracks, where there is none or one without a track. */
function begin(tracks: ArrangementTrack[]): Arrangement {
    const { arrangement, setArrangement, playheadTick } = useArrangementStore.getState();
    // Nobody opened anything: what was done before can still be undone, and the patch keeps its own time.
    setArrangement(arrangement ? { ...arrangement, tracks } : { ...emptySong(), ...songClock(), tracks }, { history: 'keep' });
    // It begins where the playhead was put on the empty timeline.
    if (playheadTick > 0) useArrangementStore.getState().seek(playheadTick);
    return useArrangementStore.getState().arrangement!;
}

/**
 * The song for something that is put in it, with the verbs that make its first
 * track where it has none: they are in the step of undo of what is put there,
 * so that one undo leaves no empty track behind.
 */
function songFor(lane: OpenLane | undefined, mintId: (prefix: string) => string): { song: Arrangement; verbs: Verb[] } {
    const { arrangement } = useArrangementStore.getState();
    if (arrangement?.tracks.length) return { song: arrangement, verbs: [] };
    const song = begin([]);
    const id = mintId('track');
    const track = { ...emptySong(lane?.name, lane?.instrument ?? id, lane?.also).tracks[0]!, id };
    return { song: { ...song, tracks: [track] }, verbs: [{ kind: 'addTrack', index: 0, track }] };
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

/** The instrument the keyboard `keys` plays now, or its drum pads, through a track or not; itself when it plays none. */
export function instrumentPlayed(keys: string, pads = false): string {
    const track = useArrangementStore.getState().arrangement?.tracks.find((item) => playsTrack(keys, item.id ?? item.ref, pads));
    return track?.ref ?? openLanes().find((lane) => lane.keys === keys && Boolean(lane.pads) === pads)?.instrument ?? keys;
}

/** What the keyboards of the patch play now, with their keys and with their drum pads. */
export function inHands(): string[] {
    const keyboards = [...useGraphStore.getState().nodes.values()].filter((node) => !node.parentId && PLAYED.has(String((node.data as Record<string, unknown>)[CORE_KIND_KEY])));
    return [...new Set(keyboards.flatMap(({ id }) => [instrumentPlayed(id), instrumentPlayed(id, true)].filter((instrument) => instrument !== id)))];
}

/** The microphones of the patch that a take is of: the one that was chosen or sung into last, or the first there is where nothing is played by hand. */
export function sungInto(): string[] {
    const { nodes, selectedNodeIds } = useGraphStore.getState();
    const inputs = [...nodes.values()].filter((node) => !node.parentId && (node.data as Record<string, unknown>)[CORE_KIND_KEY] === AUDIO_IN_KIND).map(({ id }) => id);
    const last = useInk.getState().phrases.at(-1)?.on;
    const meant = inputs.filter((id) => id === last || selectedNodeIds.has(id));
    return meant.length || inHands().length ? meant : inputs.slice(0, 1);
}

/** Whether `keys` is one of the keyboards that play the track `trackId`, or its drum pads do. */
export function playsTrack(keys: string, trackId: string, pads = false): boolean {
    const id = songId(trackId);
    return [...useGraphStore.getState().connections.values()].some((wire) => wire.track === id && wire.sourceNodeId === keys && (wire.sourcePortId === PADS) === pads);
}

/**
 * A track for a lane: the one it is, or a new one for an instrument that has
 * none, with the verbs that make it. A song that begins here begins with the
 * lane the empty timeline showed, so that none goes away or moves up.
 */
export function laneTrack(on: string | OpenLane | undefined, mintId: (prefix: string) => string): { song: Arrangement; trackId: string; verbs: Verb[] } {
    const began = !useArrangementStore.getState().arrangement?.tracks.length;
    const { song, verbs } = songFor(firstLane() ?? (typeof on === 'object' ? on : undefined), mintId);
    if (on === undefined || (began && (typeof on === 'string' || song.tracks[0]!.ref === on.instrument))) return { song, trackId: song.tracks[0]!.id!, verbs };
    if (typeof on === 'string') return { song, trackId: on, verbs: [] };
    const track = toldApart({ id: mintId('track'), name: on.name, ref: on.instrument, ...(on.also.length ? { also: on.also } : {}), clips: [] }, song.tracks);
    return { song: { ...song, tracks: [...song.tracks, track] }, trackId: track.id!, verbs: [...verbs, { kind: 'addTrack', index: song.tracks.length, track }] };
}

/**
 * A track asked for on the timeline, chosen, in one step of undo: with an
 * instrument of its own (`voice`, as the patch writes it), or of what is on
 * the canvas already (`card`). The lane that stood there first stays first.
 * The timeline opens for it.
 */
export function addTrack(of: { name: string; voice: string } | { card: string }): void {
    const { apply, mintId } = useArrangementStore.getState();
    const made = 'card' in of ? laneTrack(laneOf(of.card), mintId) : newTracks([of.name], mintId, { voice: of.voice });
    useHistoryStore.getState().begin('Add track', 'arrangement');
    try {
        apply(made.verbs);
    } finally {
        useHistoryStore.getState().commit();
    }
    useUiViewStore.getState().setDockOpen(true);
    useEditingContextStore.getState().setSelection('arrangement', { trackIds: ['trackId' in made ? made.trackId : made.trackIds[0]!] });
}

/** Whether sounds are at home on a track: it has some, or it is one that plays no instrument. */
export function holdsSound(song: Pick<Arrangement, 'sources'>, track: ArrangementTrack): boolean {
    const kinds = track.clips.map((clip) => song.sources?.[clip.sourceId]?.kind);
    return kinds.includes('audio') || (!kinds.includes('midi') && track.ref === track.id);
}

/** A new track for each of `names`, called that, under the track `under`, or under them all: for a sound, or with an instrument `voice` of its own. */
export function newTracks(names: readonly string[], mintId: (prefix: string) => string, { under, voice }: { under?: string; voice?: string } = {}): { trackIds: string[]; verbs: Verb[] } {
    const lane = firstLane();
    const began = !useArrangementStore.getState().arrangement?.tracks.length;
    // With nothing to play on the canvas, the song begins with the sound's track and no empty one above it.
    const { song: { tracks }, verbs } = began && !lane ? { song: begin([]), verbs: [] } : songFor(lane, mintId);
    const below = tracks.findIndex((track) => (track.id ?? track.ref) === under) + 1 || tracks.length;
    const tints = newTints(tracks, names.length);
    const made = names.map((name, at) => {
        const id = mintId('track');
        return { id, verb: { kind: 'addTrack', index: below + at, track: { id, name, ref: id, color: tints[at], ...(voice && { voice }), clips: [] } } satisfies Verb };
    });
    return { trackIds: made.map(({ id }) => id), verbs: [...verbs, ...made.map(({ verb }) => verb)] };
}
