// Pure, fail-closed, structurally reversible v2 timeline edits.

import type {
    Arrangement,
    ArrangementClip,
    ArrangementNote,
    ArrangementTrack,
    AutomationLane,
    AutomationPoint,
    ClipEnvelopePoint,
    ClipFade,
    Location,
    SongMeter,
    SongTempo,
    Source,
} from './types';
import { descriptorForLane, TRACK_GAIN_MAX_DB, TRACK_GAIN_MIN_DB } from './automation';
import type { SpecConn, SpecNode } from './spec';
import { groupsOf } from './groups';
import { partOf, shorter } from './rounds';
import { moveTime, type MoveTime } from './moveTime';
import { markShift, movedIn, shiftTime, undone, type Moved } from './shiftTime';
import { tidyMeters, tidyTempos } from './tempoMap';
import type { Strip } from './strips';
import { throughOn } from './through';

export interface NotePatch {
    tick?: number;
    durTick?: number;
    pitch?: number;
    vel?: number;
}

export type Verb =
    /** `shift`: it takes back time that was put in, taken out or carried elsewhere, and what plays goes along. */
    | { kind: 'compound'; verbs: Verb[]; shift?: Moved }
    | { kind: 'addSource'; source: Source }
    | { kind: 'removeSource'; sourceId: string }
    /** A sound made at `bpm` follows the song's tempo in its own key; without one it plays at its own speed. */
    | { kind: 'setSourceBpm'; sourceId: string; bpm?: number }
    | { kind: 'setSourceStrip'; sourceId: string; strip: Strip; points?: readonly AutomationPoint[] }
    | { kind: 'addTrack'; index: number; track: ArrangementTrack }
    | { kind: 'removeTrack'; trackId: string }
    | { kind: 'moveTrack'; trackId: string; index: number }
    | { kind: 'setTrackMute'; trackId: string; mute: boolean }
    | { kind: 'setTrackSolo'; trackId: string; solo: boolean }
    | { kind: 'setTrackName'; trackId: string; name?: string }
    | { kind: 'setTrackColor'; trackId: string; color?: string }
    | { kind: 'setTrackRef'; trackId: string; ref: string }
    | { kind: 'addGraphNode'; node: SpecNode; connections?: SpecConn[] }
    | { kind: 'removeGraphNode'; ref: string }
    | { kind: 'setTrackGain'; trackId: string; gainDb: number }
    | { kind: 'setTrackPan'; trackId: string; pan: number }
    | { kind: 'setTrackInto'; trackId: string; into?: string }
    | { kind: 'addClip'; trackId: string; clip: ArrangementClip }
    | { kind: 'removeClip'; clipId: string }
    | { kind: 'moveClip'; clipId: string; startTick: number; trackId?: string; index?: number }
    | { kind: 'setClipWindow'; clipId: string; startTick?: number; lengthTick?: number; sourceStart?: number; round?: number; into?: number }
    | { kind: 'setClipLocked'; clipId: string; locked: boolean }
    | { kind: 'trimClipStart'; clipId: string; startTick: number }
    | { kind: 'trimClipEnd'; clipId: string; endTick: number }
    | { kind: 'slipClip'; clipId: string; sourceStart: number }
    | { kind: 'splitClip'; clipId: string; atTick: number; left: ArrangementClip; right: ArrangementClip }
    | { kind: 'setClipGain'; clipId: string; gain?: number }
    | { kind: 'setClipThrough'; clipId: string; through?: string[] }
    | { kind: 'setClipEnvelope'; clipId: string; envelope?: ClipEnvelopePoint[] }
    | { kind: 'setClipFade'; clipId: string; edge: 'in' | 'out'; fade?: ClipFade }
    | { kind: 'setClipFades'; clipId: string; fadeIn?: ClipFade; fadeOut?: ClipFade }
    | { kind: 'setClipMute'; clipId: string; mute: boolean }
    | { kind: 'setClipLayerIndex'; clipId: string; layerIndex?: number }
    | { kind: 'setClipSource'; clipId: string; sourceId: string; sourceStart?: number; lengthTick?: number }
    | { kind: 'duplicateClip'; clipId: string; startTick: number; fork: boolean; clip: ArrangementClip; source?: Source }
    | { kind: 'addNote'; sourceId: string; index: number; note: ArrangementNote }
    | { kind: 'removeNote'; noteId: string }
    | { kind: 'editNote'; noteId: string; patch: NotePatch }
    | { kind: 'addLocation'; index: number; location: Location }
    | { kind: 'removeLocation'; locationId: string }
    | { kind: 'moveLocation'; locationId: string; startTick: number; endTick?: number }
    | { kind: 'setLocationName'; locationId: string; name: string }
    | { kind: 'setLocationLocked'; locationId: string; locked: boolean }
    | { kind: 'setLoopRange'; location?: Location }
    | { kind: 'setPunchRange'; location?: Location }
    | { kind: 'rippleTracks'; atTick: number; deltaTick: number; trackIds: string[]; excludeClipIds?: string[]; includeLocations: boolean; clipIds?: string[]; locationIds?: string[] }
    | { kind: 'ripple'; atTick: number; deltaTick: number; trackIds: string[]; excludeClipIds?: string[]; includeLocations: boolean; clipIds?: string[]; locationIds?: string[] }
    | { kind: 'insertTime'; atTick: number; durationTick: number; trackIds: string[]; moveLocations: boolean }
    | { kind: 'removeTime'; atTick: number; durationTick: number; trackIds: string[]; moveLocations: boolean }
    | ({ kind: 'moveTime'; trackIds: string[]; moveLocations: boolean } & MoveTime)
    | { kind: 'stretchClip'; clipId: string; timeRatio: number; pitchRatio: number; anchor: 'start' | 'end'; newSource: Source; newClip: ArrangementClip }
    | { kind: 'bounceClips'; trackId: string; fromTick: number; toTick: number; newSource: Source; newClip: ArrangementClip }
    | { kind: 'setTempo'; tempoBpm: number }
    | { kind: 'setTempos'; tempos: SongTempo[] }
    | { kind: 'setTimeSignature'; timeSignature: [number, number] }
    | { kind: 'setMeters'; meters: SongMeter[] }
    | { kind: 'setKey'; key?: string }
    | { kind: 'addAutomationLane'; trackId: string; index: number; lane: AutomationLane }
    | { kind: 'removeAutomationLane'; laneId: string }
    | { kind: 'setAutomationPoint'; laneId: string; point: AutomationPoint }
    | { kind: 'removeAutomationPoint'; laneId: string; tick: number }
    | { kind: 'setAutomationRange'; laneId: string; fromTick: number; toTick: number; points: AutomationPoint[] }
    | { kind: 'setAutomationLaneState'; laneId: string; state: AutomationLane['state'] }
    | { kind: 'setAutomationLaneTarget'; laneId: string; ref: string; param: number }
    | { kind: 'setAutomationLaneInterp'; laneId: string; interp: AutomationLane['interp'] };

function fail(message: string): never {
    throw new Error(`verb: ${message}`);
}
function insertAt<T>(items: readonly T[], index: number, item: T): T[] {
    const at = Math.max(0, Math.min(index, items.length));
    return [...items.slice(0, at), item, ...items.slice(at)];
}
function removeAt<T>(items: readonly T[], index: number): T[] {
    return [...items.slice(0, index), ...items.slice(index + 1)];
}
function replaceAt<T>(items: readonly T[], index: number, item: T): T[] {
    return [...items.slice(0, index), item, ...items.slice(index + 1)];
}
function sortedClips(clips: ArrangementClip[]): ArrangementClip[] {
    return clips.map((clip, index) => ({ clip, index })).sort((a, b) => a.clip.startTick - b.clip.startTick || a.index - b.index).map(({ clip }) => clip);
}
function mapTrack(arr: Arrangement, ti: number, transform: (track: ArrangementTrack) => ArrangementTrack): Arrangement {
    return { ...arr, tracks: replaceAt(arr.tracks, ti, transform(arr.tracks[ti]!)) };
}
function withOptional<T extends object, K extends keyof T>(object: T, key: K, value: T[K] | undefined, keep: (value: T[K]) => boolean = () => true): T {
    const copy = { ...object };
    if (value === undefined || !keep(value)) delete copy[key];
    else copy[key] = value;
    return copy;
}

function locateTrack(arr: Arrangement, trackId: string): { ti: number; track: ArrangementTrack } {
    const ti = arr.tracks.findIndex((track) => track.id === trackId);
    if (ti < 0) fail(`no track "${trackId}"`);
    return { ti, track: arr.tracks[ti]! };
}
function locateClip(arr: Arrangement, clipId: string): { ti: number; ci: number; track: ArrangementTrack; clip: ArrangementClip } {
    for (let ti = 0; ti < arr.tracks.length; ti++) {
        const ci = arr.tracks[ti]!.clips.findIndex((clip) => clip.id === clipId);
        if (ci >= 0) return { ti, ci, track: arr.tracks[ti]!, clip: arr.tracks[ti]!.clips[ci]! };
    }
    return fail(`no clip "${clipId}"`);
}
function locateSource(arr: Arrangement, sourceId: string): Source {
    return arr.sources?.[sourceId] ?? fail(`no source "${sourceId}"`);
}
function locateNote(arr: Arrangement, noteId: string): { sourceId: string; source: Extract<Source, { kind: 'midi' }>; ni: number; note: ArrangementNote } {
    for (const [sourceId, source] of Object.entries(arr.sources ?? {})) {
        if (source.kind !== 'midi') continue;
        const ni = source.notes.findIndex((note) => note.id === noteId);
        if (ni >= 0) return { sourceId, source, ni, note: source.notes[ni]! };
    }
    return fail(`no note "${noteId}"`);
}
function locateLane(arr: Arrangement, laneId: string): { ti: number; li: number; track: ArrangementTrack; lane: AutomationLane } {
    for (let ti = 0; ti < arr.tracks.length; ti++) {
        const lanes = arr.tracks[ti]!.automation ?? [];
        const li = lanes.findIndex((lane) => lane.id === laneId);
        if (li >= 0) return { ti, li, track: arr.tracks[ti]!, lane: lanes[li]! };
    }
    return fail(`no automation lane "${laneId}"`);
}
function locateLocation(arr: Arrangement, locationId: string): { index: number; location: Location } {
    const index = (arr.locations ?? []).findIndex((location) => location.id === locationId);
    if (index < 0) fail(`no location "${locationId}"`);
    return { index, location: arr.locations![index]! };
}
function replaceSource(arr: Arrangement, sourceId: string, source: Source): Arrangement {
    return { ...arr, sources: { ...(arr.sources ?? {}), [sourceId]: source } };
}
function validateClip(clip: ArrangementClip): void {
    if (!clip.id) fail('clip needs an id');
    if (!(clip.lengthTick > 0)) fail('clip length must be greater than zero');
    if (clip.startTick < 0 || (clip.sourceStart ?? 0) < 0) fail('clip window cannot be negative');
    if (clip.round !== undefined && !(clip.round >= 1)) fail('a clip repeats at least one tick');
}
function validateLocation(arr: Arrangement, location: Location, replacingId?: string): void {
    if (!location.id) fail('location needs an id');
    if (location.startTick < 0) fail('location cannot start below zero');
    if (['range', 'loop', 'punch', 'songRange'].includes(location.kind) && !(location.endTick! > location.startTick)) fail(`${location.kind} needs an end after its start`);
    if (['loop', 'punch', 'songRange'].includes(location.kind) && (arr.locations ?? []).some((item) => item.kind === location.kind && item.id !== replacingId)) fail(`only one ${location.kind} location is allowed`);
}
function addClip(arr: Arrangement, trackId: string, clip: ArrangementClip): Arrangement {
    validateClip(clip);
    locateSource(arr, clip.sourceId);
    if (arr.tracks.some((track) => track.clips.some((item) => item.id === clip.id))) fail(`clip "${clip.id}" already exists`);
    const { ti } = locateTrack(arr, trackId);
    return mapTrack(arr, ti, (track) => ({ ...track, clips: sortedClips([...track.clips, clip]) }));
}
function updateClip(arr: Arrangement, clipId: string, transform: (clip: ArrangementClip) => ArrangementClip): Arrangement {
    const { ti, ci, clip } = locateClip(arr, clipId);
    const changed = transform(clip);
    validateClip(changed);
    return mapTrack(arr, ti, (track) => ({ ...track, clips: sortedClips(replaceAt(track.clips, ci, changed)) }));
}
function restoreTracksInverse(before: Arrangement, after: Arrangement, trackIds: string[]): Extract<Verb, { kind: 'compound' }> {
    const ids = new Set(trackIds);
    const verbs: Verb[] = [];
    for (const track of after.tracks) if (track.id && ids.has(track.id)) for (const clip of track.clips) verbs.push({ kind: 'removeClip', clipId: clip.id! });
    for (const track of before.tracks) if (track.id && ids.has(track.id)) for (const clip of track.clips) verbs.push({ kind: 'addClip', trackId: track.id, clip });
    return { kind: 'compound', verbs };
}
/** The lines of dials and levels as they were. */
function restoreLinesInverse(before: Arrangement, after: Arrangement): Verb[] {
    return before.tracks.flatMap((track, ti) => (track.automation ?? []).flatMap((lane, index): Verb[] => (lane === after.tracks[ti]!.automation?.[index] ? [] : [
        { kind: 'removeAutomationLane', laneId: lane.id! },
        { kind: 'addAutomationLane', trackId: track.id!, index, lane },
    ])));
}
/** Marks, sections and the loop as they were: those that came go, those that are still there go back, and those that went come back in their place. */
function restoreLocationsInverse(before: Arrangement, after: Arrangement): Verb[] {
    const were = new Set((before.locations ?? []).map(({ id }) => id));
    const left = new Map((after.locations ?? []).map((location) => [location.id, location]));
    const came = [...left.keys()].filter((id) => !were.has(id)).map((locationId): Verb => ({ kind: 'removeLocation', locationId: locationId! }));
    return [...came, ...(before.locations ?? []).flatMap((location, index): Verb[] => {
        const now = left.get(location.id);
        if (!now) return [{ kind: 'addLocation', index, location }];
        if (now === location) return [];
        return [{ kind: 'moveLocation', locationId: location.id!, startTick: location.startTick, endTick: location.endTick }];
    })];
}
/** All of the song as it was before `moved` came over its times. */
function restoreSongInverse(before: Arrangement, after: Arrangement, trackIds: string[], moved: Moved): Verb {
    const { verbs } = restoreTracksInverse(before, after, trackIds);
    return { kind: 'compound', verbs: [...verbs, ...restoreLinesInverse(before, after), ...restoreLocationsInverse(before, after), ...(before.meters && after.meters !== before.meters ? [{ kind: 'setMeters' as const, meters: before.meters }] : []), ...(before.tempos && after.tempos !== before.tempos ? [{ kind: 'setTempos' as const, tempos: before.tempos }] : [])], shift: undone(moved) };
}

const BAD_FADE = 'invalid clip fade: it is {lengthTick}, no longer than its clip';
const fadeFits = (fade: ClipFade | undefined, clip: ArrangementClip): boolean => !fade || (fade.lengthTick >= 0 && fade.lengthTick <= clip.lengthTick);

export function applyVerb(arr: Arrangement, verb: Verb): { next: Arrangement; inverse: Verb } {
    switch (verb.kind) {
        case 'compound': {
            const result = applyVerbs(arr, verb.verbs);
            if (verb.shift) markShift(result.next, verb.shift);
            return { next: result.next, inverse: { kind: 'compound', verbs: result.inverse, ...(verb.shift && { shift: undone(verb.shift) }) } };
        }
        case 'addSource': {
            if (!verb.source.id) fail('addSource needs an id');
            if (arr.sources?.[verb.source.id]) fail(`source "${verb.source.id}" already exists`);
            if (verb.source.kind === 'audio' && verb.source.id !== `src:audio:${verb.source.assetId.toLowerCase()}`) fail('audio source id must be its content address');
            return { next: { ...arr, sources: { ...(arr.sources ?? {}), [verb.source.id]: verb.source } }, inverse: { kind: 'removeSource', sourceId: verb.source.id } };
        }
        case 'removeSource': {
            const source = locateSource(arr, verb.sourceId);
            if (arr.tracks.some((track) => track.clips.some((clip) => clip.sourceId === verb.sourceId))) fail(`source "${verb.sourceId}" is still referenced`);
            const sources = { ...(arr.sources ?? {}) };
            delete sources[verb.sourceId];
            const next = { ...arr };
            if (Object.keys(sources).length > 0) next.sources = sources;
            else delete next.sources;
            return { next, inverse: { kind: 'addSource', source } };
        }
        case 'setSourceBpm': {
            const source = locateSource(arr, verb.sourceId);
            if (source.kind !== 'audio') fail('only a sound has a tempo of its own');
            if (verb.bpm !== undefined && !(verb.bpm > 0 && verb.bpm <= 1000)) fail('a tempo is over 0 and at most 1000');
            const sources = { ...arr.sources, [verb.sourceId]: withOptional(source, 'naturalBpm', verb.bpm) };
            return { next: { ...arr, sources }, inverse: { kind: 'setSourceBpm', sourceId: verb.sourceId, bpm: source.naturalBpm } };
        }
        case 'setSourceStrip': {
            const source = locateSource(arr, verb.sourceId);
            if (source.kind !== 'midi') fail('only notes are bent');
            const next = withOptional(source, verb.strip, verb.points?.length ? verb.points : undefined);
            return { next: { ...arr, sources: { ...arr.sources, [verb.sourceId]: next } }, inverse: { kind: 'setSourceStrip', sourceId: verb.sourceId, strip: verb.strip, points: source[verb.strip] } };
        }
        case 'addTrack': {
            if (!verb.track.id) fail('addTrack needs an id');
            if (arr.tracks.some((track) => track.id === verb.track.id)) fail(`track "${verb.track.id}" already exists`);
            return { next: { ...arr, tracks: insertAt(arr.tracks, verb.index, verb.track) }, inverse: { kind: 'removeTrack', trackId: verb.track.id } };
        }
        case 'removeTrack': {
            const { ti, track } = locateTrack(arr, verb.trackId);
            return { next: { ...arr, tracks: removeAt(arr.tracks, ti) }, inverse: { kind: 'addTrack', index: ti, track } };
        }
        case 'moveTrack': {
            const { ti, track } = locateTrack(arr, verb.trackId);
            if (!Number.isInteger(verb.index)) fail('track index must be an integer');
            const without = removeAt(arr.tracks, ti);
            const index = Math.max(0, Math.min(verb.index, without.length));
            return {
                next: { ...arr, tracks: insertAt(without, index, track) },
                inverse: { kind: 'moveTrack', trackId: verb.trackId, index: ti },
            };
        }
        case 'setTrackMute': {
            const { ti, track } = locateTrack(arr, verb.trackId);
            return { next: mapTrack(arr, ti, (item) => withOptional(item, 'mute', verb.mute ? true : undefined)), inverse: { kind: 'setTrackMute', trackId: verb.trackId, mute: track.mute === true } };
        }
        case 'setTrackSolo': {
            const { ti, track } = locateTrack(arr, verb.trackId);
            return { next: mapTrack(arr, ti, (item) => withOptional(item, 'solo', verb.solo ? true : undefined)), inverse: { kind: 'setTrackSolo', trackId: verb.trackId, solo: track.solo === true } };
        }
        case 'setTrackInto': {
            const { ti, track } = locateTrack(arr, verb.trackId);
            if (verb.into !== undefined) {
                locateTrack(arr, verb.into);
                if (verb.into === verb.trackId || groupsOf(arr.tracks, verb.into).includes(verb.trackId)) fail(`track "${verb.trackId}" cannot go into itself`);
            }
            return { next: mapTrack(arr, ti, (item) => withOptional(item, 'into', verb.into)), inverse: { kind: 'setTrackInto', trackId: verb.trackId, into: track.into } };
        }
        case 'setTrackName': {
            const { ti, track } = locateTrack(arr, verb.trackId);
            return { next: mapTrack(arr, ti, (item) => withOptional(item, 'name', verb.name)), inverse: { kind: 'setTrackName', trackId: verb.trackId, name: track.name } };
        }
        case 'setTrackColor': {
            const { ti, track } = locateTrack(arr, verb.trackId);
            return { next: mapTrack(arr, ti, (item) => withOptional(item, 'color', verb.color)), inverse: { kind: 'setTrackColor', trackId: verb.trackId, color: track.color } };
        }
        /*
         * A track's `ref` is its BINDING to the node in the song's own graph
         * that makes its sound. A brand-new track carried the literal string
         * `'track-1'` over an empty graph, `conduct` could not resolve it, and
         * nothing in the app could ever change it — so a track drawn by hand was
         * silent by construction and there was no gesture that fixed it
         * (UX-INV Q2 cause 2). Binding is an ordinary reversible edit like every
         * other, so Ctrl+Z takes it back.
         */
        case 'setTrackRef': {
            if (!verb.ref) fail('setTrackRef needs a ref');
            const { ti, track } = locateTrack(arr, verb.trackId);
            return { next: mapTrack(arr, ti, (item) => ({ ...item, ref: verb.ref })), inverse: { kind: 'setTrackRef', trackId: verb.trackId, ref: track.ref } };
        }
        /*
         * The song's graph half. `arr.graph` is the thing `conduct` lowers — NOT
         * the canvas graph — so choosing an instrument for a track has to write a
         * node into it. Structurally reversible in the same shape as
         * addTrack/removeTrack: the inverse carries the node AND every wire that
         * touched it, so an undo restores the patch exactly.
         */
        /*
         * Both write `connections` unconditionally, even empty. An optional key
         * that appears and disappears cannot round-trip: "absent -> wire added
         * -> wire removed" would land on `[]` where there was nothing, and the
         * inverse would not be an inverse. Present-and-possibly-empty is the
         * canonical form every authored song already uses.
         */
        case 'addGraphNode': {
            if (!verb.node.ref) fail('addGraphNode needs a ref');
            if (arr.graph.nodes.some((node) => node.ref === verb.node.ref)) fail(`graph node "${verb.node.ref}" already exists`);
            const graph = {
                ...arr.graph,
                nodes: [...arr.graph.nodes, verb.node],
                connections: [...(arr.graph.connections ?? []), ...(verb.connections ?? [])],
            };
            return { next: { ...arr, graph }, inverse: { kind: 'removeGraphNode', ref: verb.node.ref } };
        }
        case 'removeGraphNode': {
            const node = arr.graph.nodes.find((item) => item.ref === verb.ref);
            if (!node) fail(`no graph node "${verb.ref}"`);
            const touches = (endpoint: string) => endpoint.split(':')[0]!.trim() === verb.ref;
            const wires = arr.graph.connections ?? [];
            const removed = wires.filter((wire) => touches(wire.from) || touches(wire.to));
            const graph = {
                ...arr.graph,
                nodes: arr.graph.nodes.filter((item) => item.ref !== verb.ref),
                connections: wires.filter((wire) => !touches(wire.from) && !touches(wire.to)),
            };
            return { next: { ...arr, graph }, inverse: { kind: 'addGraphNode', node, connections: removed } };
        }
        case 'setTrackGain': {
            if (!Number.isFinite(verb.gainDb)) fail('track gain must be finite');
            const { ti, track } = locateTrack(arr, verb.trackId);
            const gainDb = Math.max(TRACK_GAIN_MIN_DB, Math.min(TRACK_GAIN_MAX_DB, verb.gainDb));
            return { next: mapTrack(arr, ti, (item) => withOptional(item, 'gainDb', gainDb === 0 ? undefined : gainDb)), inverse: { kind: 'setTrackGain', trackId: verb.trackId, gainDb: track.gainDb ?? 0 } };
        }
        case 'setTrackPan': {
            if (!Number.isFinite(verb.pan)) fail('track pan must be finite');
            const { ti, track } = locateTrack(arr, verb.trackId);
            const pan = Math.max(-1, Math.min(1, verb.pan));
            return { next: mapTrack(arr, ti, (item) => withOptional(item, 'pan', pan === 0 ? undefined : pan)), inverse: { kind: 'setTrackPan', trackId: verb.trackId, pan: track.pan ?? 0 } };
        }
        case 'addClip':
            return { next: addClip(arr, verb.trackId, verb.clip), inverse: { kind: 'removeClip', clipId: verb.clip.id! } };
        case 'removeClip': {
            const { ti, ci, track, clip } = locateClip(arr, verb.clipId);
            return { next: mapTrack(arr, ti, (item) => ({ ...item, clips: removeAt(item.clips, ci) })), inverse: { kind: 'addClip', trackId: track.id!, clip } };
        }
        case 'moveClip': {
            const found = locateClip(arr, verb.clipId);
            if (verb.startTick < 0) fail('clip cannot move below zero');
            const targetId = verb.trackId ?? found.track.id!;
            locateTrack(arr, targetId);
            let next = mapTrack(arr, found.ti, (track) => ({ ...track, clips: removeAt(track.clips, found.ci) }));
            const { through } = found.clip;
            const from = found.track.id ?? found.track.ref;
            // The effects it alone goes through stand on its track: on another it goes through some like them.
            const leaves = through !== undefined && targetId !== from;
            const clip: ArrangementClip = { ...found.clip, ...(leaves && { through: throughOn(through, from, targetId) }), startTick: verb.startTick };
            if (verb.index === undefined) next = addClip(next, targetId, clip);
            else {
                const target = locateTrack(next, targetId);
                next = mapTrack(next, target.ti, (track) => ({ ...track, clips: insertAt(track.clips, verb.index!, clip) }));
            }
            const back: Verb = { kind: 'moveClip', clipId: verb.clipId, startTick: found.clip.startTick, trackId: found.track.id, index: found.ci };
            return { next, inverse: leaves ? { kind: 'compound', verbs: [back, { kind: 'setClipThrough', clipId: verb.clipId, through }] } : back };
        }
        case 'setClipWindow': {
            const { clip } = locateClip(arr, verb.clipId);
            let changed = { ...clip };
            const inverse: Extract<Verb, { kind: 'setClipWindow' }> = { kind: 'setClipWindow', clipId: verb.clipId };
            if ('startTick' in verb) { inverse.startTick = clip.startTick; changed.startTick = verb.startTick!; }
            if ('lengthTick' in verb) { inverse.lengthTick = clip.lengthTick; changed.lengthTick = verb.lengthTick!; }
            if ('sourceStart' in verb) { inverse.sourceStart = clip.sourceStart; changed = withOptional(changed, 'sourceStart', verb.sourceStart, (value) => value !== 0); }
            if ('round' in verb) { inverse.round = clip.round; changed = withOptional(changed, 'round', verb.round); }
            if ('into' in verb) { inverse.into = clip.into; changed = withOptional(changed, 'into', verb.into, (value) => value !== 0); }
            return { next: updateClip(arr, verb.clipId, () => changed), inverse };
        }
        case 'setClipLocked': {
            const { clip } = locateClip(arr, verb.clipId);
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, 'locked', verb.locked || undefined)), inverse: { kind: 'setClipLocked', clipId: verb.clipId, locked: clip.locked === true } };
        }
        case 'trimClipStart': {
            const { clip } = locateClip(arr, verb.clipId);
            const delta = verb.startTick - clip.startTick;
            const lengthTick = clip.lengthTick - delta;
            const changed = partOf(arr, clip, verb.startTick, clip.startTick + clip.lengthTick);
            if ((changed.sourceStart ?? 0) < 0 || !(lengthTick > 0)) fail('invalid front trim');
            // The fades go with the edges.
            if (clip.fadeIn) changed.fadeIn = shorter(clip.fadeIn, lengthTick);
            if (clip.fadeOut) changed.fadeOut = shorter(clip.fadeOut, lengthTick);
            return { next: updateClip(arr, verb.clipId, () => changed), inverse: { kind: 'compound', verbs: [{ kind: 'removeClip', clipId: verb.clipId }, { kind: 'addClip', trackId: locateClip(arr, verb.clipId).track.id!, clip }] } };
        }
        case 'trimClipEnd': {
            const { clip, track } = locateClip(arr, verb.clipId);
            const lengthTick = verb.endTick - clip.startTick;
            if (!(lengthTick > 0)) fail('invalid end trim');
            const changed = partOf(arr, clip, clip.startTick, verb.endTick);
            // The fades go with the edges.
            if (clip.fadeIn) changed.fadeIn = shorter(clip.fadeIn, lengthTick);
            if (clip.fadeOut) changed.fadeOut = shorter(clip.fadeOut, lengthTick);
            return { next: updateClip(arr, verb.clipId, () => changed), inverse: { kind: 'compound', verbs: [{ kind: 'removeClip', clipId: verb.clipId }, { kind: 'addClip', trackId: track.id!, clip }] } };
        }
        case 'slipClip': {
            if (verb.sourceStart < 0) fail('source start cannot be negative');
            const { clip } = locateClip(arr, verb.clipId);
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, 'sourceStart', verb.sourceStart || undefined)), inverse: { kind: 'slipClip', clipId: verb.clipId, sourceStart: clip.sourceStart ?? 0 } };
        }
        case 'splitClip': {
            const { clip, track } = locateClip(arr, verb.clipId);
            if (!(verb.atTick > clip.startTick && verb.atTick < clip.startTick + clip.lengthTick)) fail('split point must be inside the clip');
            const delta = verb.atTick - clip.startTick;
            const defaultFade = Math.max(1, Math.round((arr.ppq ?? 960) * arr.tempoBpm / 60_000));
            const { sourceId, startTick, lengthTick, sourceStart, round, into } = clip;
            const piece = (named: ArrangementClip, from: number, to: number) => partOf(arr, { ...named, sourceId, startTick, lengthTick, sourceStart, round, into }, from, to);
            const left = { ...piece(verb.left, startTick, verb.atTick), fadeOut: verb.left.fadeOut ?? { lengthTick: Math.min(defaultFade, delta) } };
            const right = { ...piece(verb.right, verb.atTick, startTick + lengthTick), fadeIn: verb.right.fadeIn ?? { lengthTick: Math.min(defaultFade, lengthTick - delta) } };
            let next = applyVerb(arr, { kind: 'removeClip', clipId: verb.clipId }).next;
            next = addClip(next, track.id!, left);
            next = addClip(next, track.id!, right);
            return { next, inverse: { kind: 'compound', verbs: [{ kind: 'removeClip', clipId: left.id! }, { kind: 'removeClip', clipId: right.id! }, { kind: 'addClip', trackId: track.id!, clip }] } };
        }
        case 'setClipGain': {
            const { clip } = locateClip(arr, verb.clipId);
            if (verb.gain !== undefined && verb.gain < 0) fail('gain cannot be negative');
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, 'gain', verb.gain, (value) => value !== 1)), inverse: { kind: 'setClipGain', clipId: verb.clipId, gain: clip.gain } };
        }
        case 'setClipThrough': {
            const { clip } = locateClip(arr, verb.clipId);
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, 'through', verb.through?.length ? verb.through : undefined)), inverse: { kind: 'setClipThrough', clipId: verb.clipId, through: clip.through } };
        }
        case 'setClipEnvelope': {
            const { clip } = locateClip(arr, verb.clipId);
            const envelope = verb.envelope?.length ? [...verb.envelope].sort((a, b) => a.tick - b.tick) : undefined;
            if (envelope?.some((point) => point.tick < 0 || point.tick > clip.lengthTick || point.gain < 0)) fail('invalid clip envelope');
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, 'envelope', envelope)), inverse: { kind: 'setClipEnvelope', clipId: verb.clipId, envelope: clip.envelope } };
        }
        case 'setClipFade': {
            const { clip } = locateClip(arr, verb.clipId);
            if (!fadeFits(verb.fade, clip)) fail(BAD_FADE);
            const key = verb.edge === 'in' ? 'fadeIn' : 'fadeOut';
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, key, verb.fade)), inverse: { kind: 'setClipFade', clipId: verb.clipId, edge: verb.edge, fade: clip[key] } };
        }
        case 'setClipFades': {
            const { clip } = locateClip(arr, verb.clipId);
            if (!fadeFits(verb.fadeIn, clip) || !fadeFits(verb.fadeOut, clip)) fail(BAD_FADE);
            let changed = withOptional(clip, 'fadeIn', verb.fadeIn);
            changed = withOptional(changed, 'fadeOut', verb.fadeOut);
            return { next: updateClip(arr, verb.clipId, () => changed), inverse: { kind: 'setClipFades', clipId: verb.clipId, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut } };
        }
        case 'setClipMute': {
            const { clip } = locateClip(arr, verb.clipId);
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, 'mute', verb.mute ? true : undefined)), inverse: { kind: 'setClipMute', clipId: verb.clipId, mute: clip.mute === true } };
        }
        case 'setClipLayerIndex': {
            const { clip } = locateClip(arr, verb.clipId);
            return { next: updateClip(arr, verb.clipId, (item) => withOptional(item, 'layerIndex', verb.layerIndex)), inverse: { kind: 'setClipLayerIndex', clipId: verb.clipId, layerIndex: clip.layerIndex } };
        }
        case 'setClipSource': {
            locateSource(arr, verb.sourceId);
            const { clip } = locateClip(arr, verb.clipId);
            let changed: ArrangementClip = { ...clip, sourceId: verb.sourceId };
            changed = withOptional(changed, 'sourceStart', verb.sourceStart, (value) => value !== 0);
            if (verb.lengthTick !== undefined) changed.lengthTick = verb.lengthTick;
            return { next: updateClip(arr, verb.clipId, () => changed), inverse: { kind: 'setClipSource', clipId: verb.clipId, sourceId: clip.sourceId, sourceStart: clip.sourceStart, lengthTick: clip.lengthTick } };
        }
        case 'duplicateClip': {
            const { clip, track } = locateClip(arr, verb.clipId);
            let next = arr;
            if (verb.fork) {
                if (!verb.source) fail('forked duplicate needs a source');
                next = applyVerb(next, { kind: 'addSource', source: verb.source }).next;
            }
            const duplicate = { ...verb.clip, sourceId: verb.fork ? verb.source!.id : clip.sourceId, startTick: verb.startTick };
            next = addClip(next, track.id!, duplicate);
            const undo: Verb[] = [{ kind: 'removeClip', clipId: duplicate.id! }];
            if (verb.fork) undo.push({ kind: 'removeSource', sourceId: verb.source!.id });
            return { next, inverse: { kind: 'compound', verbs: undo } };
        }
        case 'addNote': {
            if (!verb.note.id) fail('addNote needs an id');
            const source = locateSource(arr, verb.sourceId);
            if (source.kind !== 'midi') fail('notes can only be added to MIDI sources');
            return { next: replaceSource(arr, verb.sourceId, { ...source, notes: insertAt(source.notes, verb.index, verb.note) }), inverse: { kind: 'removeNote', noteId: verb.note.id } };
        }
        case 'removeNote': {
            const { sourceId, source, ni, note } = locateNote(arr, verb.noteId);
            return { next: replaceSource(arr, sourceId, { ...source, notes: removeAt(source.notes, ni) }), inverse: { kind: 'addNote', sourceId, index: ni, note } };
        }
        case 'editNote': {
            const { sourceId, source, ni, note } = locateNote(arr, verb.noteId);
            const before: NotePatch = {};
            const changed = { ...note };
            for (const key of Object.keys(verb.patch) as (keyof NotePatch)[]) {
                before[key] = note[key] as number | undefined;
                const value = verb.patch[key];
                if (value === undefined) delete changed[key];
                else changed[key] = value;
            }
            return { next: replaceSource(arr, sourceId, { ...source, notes: replaceAt(source.notes, ni, changed) }), inverse: { kind: 'editNote', noteId: verb.noteId, patch: before } };
        }
        case 'addLocation': {
            validateLocation(arr, verb.location);
            if ((arr.locations ?? []).some((location) => location.id === verb.location.id)) fail(`location "${verb.location.id}" already exists`);
            return { next: { ...arr, locations: insertAt(arr.locations ?? [], verb.index, verb.location) }, inverse: { kind: 'removeLocation', locationId: verb.location.id! } };
        }
        case 'removeLocation': {
            const { index, location } = locateLocation(arr, verb.locationId);
            if (location.kind === 'songRange') fail('songRange cannot be removed');
            const locations = removeAt(arr.locations ?? [], index);
            const next = { ...arr };
            if (locations.length) next.locations = locations; else delete next.locations;
            return { next, inverse: { kind: 'addLocation', index, location } };
        }
        case 'moveLocation': {
            const { index, location } = locateLocation(arr, verb.locationId);
            if (location.locked) fail(`location "${verb.locationId}" is locked`);
            let changed: Location = { ...location, startTick: verb.startTick };
            changed = withOptional(changed, 'endTick', verb.endTick);
            validateLocation(arr, changed, location.id);
            return { next: { ...arr, locations: replaceAt(arr.locations ?? [], index, changed) }, inverse: { kind: 'moveLocation', locationId: verb.locationId, startTick: location.startTick, endTick: location.endTick } };
        }
        case 'setLocationName': {
            const { index, location } = locateLocation(arr, verb.locationId);
            return { next: { ...arr, locations: replaceAt(arr.locations ?? [], index, { ...location, name: verb.name }) }, inverse: { kind: 'setLocationName', locationId: verb.locationId, name: location.name } };
        }
        case 'setLocationLocked': {
            const { index, location } = locateLocation(arr, verb.locationId);
            return { next: { ...arr, locations: replaceAt(arr.locations ?? [], index, withOptional(location, 'locked', verb.locked ? true : undefined)) }, inverse: { kind: 'setLocationLocked', locationId: verb.locationId, locked: location.locked === true } };
        }
        case 'setLoopRange':
        case 'setPunchRange': {
            const kind = verb.kind === 'setLoopRange' ? 'loop' : 'punch';
            const existingIndex = (arr.locations ?? []).findIndex((location) => location.kind === kind);
            const existing = existingIndex >= 0 ? arr.locations![existingIndex]! : undefined;
            let locations = arr.locations ?? [];
            if (verb.location) {
                const location: Location = { ...verb.location, kind };
                validateLocation(arr, location, existing?.id);
                locations = existing ? replaceAt(locations, existingIndex, location) : [...locations, location];
            } else if (existing) locations = removeAt(locations, existingIndex);
            else fail(`no ${kind} range to remove`);
            const next = { ...arr };
            if (locations.length) next.locations = locations; else delete next.locations;
            return { next, inverse: { kind: verb.kind, location: existing } };
        }
        case 'ripple':
        case 'rippleTracks': {
            if (verb.deltaTick === 0) fail('ripple delta cannot be zero');
            const trackIds = new Set(verb.trackIds);
            for (const id of trackIds) locateTrack(arr, id);
            const excluded = new Set(verb.excludeClipIds ?? []);
            const explicit = verb.clipIds ? new Set(verb.clipIds) : undefined;
            const movedIds: string[] = [];
            const tracks = arr.tracks.map((track) => {
                if (!track.id || !trackIds.has(track.id)) return track;
                const moving = new Set(track.clips.filter((clip) => explicit ? explicit.has(clip.id!) : clip.startTick >= verb.atTick && !excluded.has(clip.id!)).map((clip) => clip.id!));
                const changed = track.clips.map((clip) => moving.has(clip.id!) ? { ...clip, startTick: clip.startTick + verb.deltaTick } : clip);
                if (changed.some((clip) => clip.startTick < 0)) fail('ripple would move a clip below zero');
                for (let i = 0; i < changed.length; i++) for (let j = i + 1; j < changed.length; j++) {
                    if (moving.has(changed[i]!.id!) === moving.has(changed[j]!.id!)) continue;
                    const overlaps = changed[i]!.startTick < changed[j]!.startTick + changed[j]!.lengthTick && changed[j]!.startTick < changed[i]!.startTick + changed[i]!.lengthTick;
                    if (overlaps) fail('ripple would create a clip overlap');
                }
                movedIds.push(...moving);
                return { ...track, clips: sortedClips(changed) };
            });
            const allowedLocation = (location: Location) => !location.locked && !['loop', 'punch', 'songRange'].includes(location.kind);
            const explicitLocations = verb.locationIds ? new Set(verb.locationIds) : undefined;
            const locationIds: string[] = [];
            const locations = (arr.locations ?? []).map((location) => {
                const moving = verb.includeLocations && allowedLocation(location) && (explicitLocations ? explicitLocations.has(location.id!) : location.startTick >= verb.atTick);
                if (!moving) return location;
                const startTick = location.startTick + verb.deltaTick;
                const endTick = location.endTick === undefined ? undefined : location.endTick + verb.deltaTick;
                if (startTick < 0) fail('ripple would move a location below zero');
                locationIds.push(location.id!);
                return withOptional({ ...location, startTick }, 'endTick', endTick);
            });
            const next: Arrangement = { ...arr, tracks };
            if (arr.locations) next.locations = locations;
            return { next, inverse: { ...verb, deltaTick: -verb.deltaTick, clipIds: movedIds, locationIds } };
        }
        case 'insertTime':
        case 'removeTime': {
            if (!(verb.durationTick > 0) || verb.atTick < 0) fail('invalid time range');
            for (const id of verb.trackIds) locateTrack(arr, id);
            const by = verb.kind === 'insertTime' ? verb.durationTick : -verb.durationTick;
            const next = shiftTime(arr, verb.atTick, by, new Set(verb.trackIds), verb.moveLocations);
            return { next, inverse: restoreSongInverse(arr, next, verb.trackIds, { at: verb.atTick, by }) };
        }
        case 'moveTime': {
            const { fromTick, toTick, atTick, copy } = verb;
            if (!(toTick > fromTick) || fromTick < 0 || atTick < 0) fail('invalid time range');
            for (const id of verb.trackIds) locateTrack(arr, id);
            const next = moveTime(arr, { fromTick, toTick, atTick, copy }, new Set(verb.trackIds), verb.moveLocations);
            return { next, inverse: next === arr ? { kind: 'compound', verbs: [] } : restoreSongInverse(arr, next, verb.trackIds, movedIn(next)!) };
        }
        case 'stretchClip': {
            if (!(verb.timeRatio > 0) || !(verb.pitchRatio > 0)) fail('stretch ratios must be positive');
            const { clip, track } = locateClip(arr, verb.clipId);
            let next = applyVerb(arr, { kind: 'addSource', source: verb.newSource }).next;
            next = applyVerb(next, { kind: 'removeClip', clipId: verb.clipId }).next;
            next = addClip(next, track.id!, verb.newClip);
            return { next, inverse: { kind: 'compound', verbs: [{ kind: 'removeClip', clipId: verb.newClip.id! }, { kind: 'addClip', trackId: track.id!, clip }, { kind: 'removeSource', sourceId: verb.newSource.id }] } };
        }
        case 'bounceClips': {
            if (!(verb.toTick > verb.fromTick)) fail('invalid bounce range');
            const { track } = locateTrack(arr, verb.trackId);
            const originals = track.clips.filter((clip) => clip.startTick < verb.toTick && clip.startTick + clip.lengthTick > verb.fromTick);
            let next = applyVerb(arr, { kind: 'addSource', source: verb.newSource }).next;
            for (const clip of originals) next = applyVerb(next, { kind: 'removeClip', clipId: clip.id! }).next;
            next = addClip(next, verb.trackId, verb.newClip);
            return { next, inverse: { kind: 'compound', verbs: [{ kind: 'removeClip', clipId: verb.newClip.id! }, { kind: 'removeSource', sourceId: verb.newSource.id }, ...originals.map((clip) => ({ kind: 'addClip', trackId: verb.trackId, clip } as Verb))] } };
        }
        case 'setTempo':
            // A song that changes its tempo is faster or slower as a whole, and changes where it did.
            if (arr.tempos) return applyVerb(arr, { kind: 'setTempos', tempos: arr.tempos.map((point) => ({ ...point, bpm: point.bpm * verb.tempoBpm / arr.tempoBpm })) });
            return { next: { ...arr, tempoBpm: verb.tempoBpm }, inverse: { kind: 'setTempo', tempoBpm: arr.tempoBpm } };
        case 'setTempos': {
            const tempos = tidyTempos(verb.tempos);
            const tempoBpm = tempos?.[0]!.bpm ?? verb.tempos[0]?.bpm ?? arr.tempoBpm;
            return { next: { ...withOptional(arr, 'tempos', tempos), tempoBpm }, inverse: { kind: 'setTempos', tempos: arr.tempos ?? [{ tick: 0, bpm: arr.tempoBpm }] } };
        }
        case 'setKey':
            return { next: withOptional(arr, 'key', verb.key), inverse: { kind: 'setKey', key: arr.key } };
        case 'setTimeSignature': {
            const previous = arr.timeSignature ?? [4, 4];
            // In a song that changes its meter, that is the one it begins in.
            if (arr.meters) return applyVerb(arr, { kind: 'setMeters', meters: [{ tick: 0, beats: verb.timeSignature[0], unit: verb.timeSignature[1] }, ...arr.meters.slice(1)] });
            return { next: { ...arr, timeSignature: verb.timeSignature }, inverse: { kind: 'setTimeSignature', timeSignature: previous } };
        }
        case 'setMeters': {
            const [beats, unit] = arr.timeSignature ?? [4, 4];
            const meters = tidyMeters(verb.meters, arr.ppq);
            const first = meters?.[0] ?? verb.meters[0] ?? { beats, unit };
            return {
                next: { ...withOptional(arr, 'meters', meters), timeSignature: [first.beats, first.unit] },
                inverse: { kind: 'setMeters', meters: arr.meters ?? [{ tick: 0, beats, unit }] },
            };
        }
        case 'addAutomationLane': {
            if (!verb.lane.id) fail('addAutomationLane needs an id');
            const { ti } = locateTrack(arr, verb.trackId);
            return { next: mapTrack(arr, ti, (track) => ({ ...track, automation: insertAt(track.automation ?? [], verb.index, verb.lane) })), inverse: { kind: 'removeAutomationLane', laneId: verb.lane.id } };
        }
        case 'removeAutomationLane': {
            const { ti, li, track, lane } = locateLane(arr, verb.laneId);
            const next = mapTrack(arr, ti, (item) => {
                const lanes = removeAt(item.automation ?? [], li);
                return withOptional(item, 'automation', lanes.length ? lanes : undefined);
            });
            return { next, inverse: { kind: 'addAutomationLane', trackId: track.id!, index: li, lane } };
        }
        case 'setAutomationPoint': {
            const { ti, li, lane } = locateLane(arr, verb.laneId);
            if (!Number.isFinite(verb.point.tick) || verb.point.tick < 0) fail('automation point tick must be zero or greater');
            if (!Number.isFinite(verb.point.value)) fail('automation point value must be finite');
            const descriptor = descriptorForLane(arr, lane);
            const point = descriptor ? { ...verb.point, value: Math.max(descriptor.min, Math.min(descriptor.max, verb.point.value)) } : verb.point;
            const index = lane.points.findIndex((point) => point.tick === verb.point.tick);
            const points = [...(index >= 0 ? removeAt(lane.points, index) : lane.points), point].sort((a, b) => a.tick - b.tick);
            const next = mapTrack(arr, ti, (track) => ({ ...track, automation: replaceAt(track.automation ?? [], li, { ...lane, points }) }));
            return { next, inverse: index >= 0 ? { kind: 'setAutomationPoint', laneId: verb.laneId, point: lane.points[index]! } : { kind: 'removeAutomationPoint', laneId: verb.laneId, tick: verb.point.tick } };
        }
        case 'removeAutomationPoint': {
            const { ti, li, lane } = locateLane(arr, verb.laneId);
            const index = lane.points.findIndex((point) => point.tick === verb.tick);
            if (index < 0) fail(`lane "${verb.laneId}" has no point at tick ${verb.tick}`);
            const next = mapTrack(arr, ti, (track) => ({ ...track, automation: replaceAt(track.automation ?? [], li, { ...lane, points: removeAt(lane.points, index) }) }));
            return { next, inverse: { kind: 'setAutomationPoint', laneId: verb.laneId, point: lane.points[index]! } };
        }
        case 'setAutomationRange': {
            const { ti, li, lane } = locateLane(arr, verb.laneId);
            if (!(verb.toTick >= verb.fromTick) || verb.fromTick < 0) fail('automation range is invalid');
            const descriptor = descriptorForLane(arr, lane);
            const normalized = verb.points.map((point) => ({
                tick: Math.max(0, Math.round(point.tick)),
                value: descriptor ? Math.max(descriptor.min, Math.min(descriptor.max, point.value)) : point.value,
            }));
            if (normalized.some((point) => !Number.isFinite(point.value))) fail('automation point value must be finite');
            const affectedFrom = Math.min(verb.fromTick, ...normalized.map((point) => point.tick));
            const affectedTo = Math.max(verb.toTick, ...normalized.map((point) => point.tick));
            const replaced = lane.points.filter((point) => point.tick >= affectedFrom && point.tick <= affectedTo);
            const byTick = new Map<number, AutomationPoint>();
            for (const point of lane.points) if (point.tick < affectedFrom || point.tick > affectedTo) byTick.set(point.tick, point);
            for (const point of normalized) byTick.set(point.tick, point);
            const points = [...byTick.values()].sort((a, b) => a.tick - b.tick);
            const next = mapTrack(arr, ti, (track) => ({ ...track, automation: replaceAt(track.automation ?? [], li, { ...lane, points }) }));
            return { next, inverse: { kind: 'setAutomationRange', laneId: verb.laneId, fromTick: affectedFrom, toTick: affectedTo, points: replaced } };
        }
        case 'setAutomationLaneState': {
            const { ti, li, lane } = locateLane(arr, verb.laneId);
            const state = verb.state ?? 'Play';
            const next = mapTrack(arr, ti, (track) => ({ ...track, automation: replaceAt(track.automation ?? [], li, withOptional(lane, 'state', state === 'Play' ? undefined : state)) }));
            return { next, inverse: { kind: 'setAutomationLaneState', laneId: verb.laneId, state: lane.state ?? 'Play' } };
        }
        case 'setAutomationLaneTarget': {
            const { ti, li, lane } = locateLane(arr, verb.laneId);
            const next = mapTrack(arr, ti, (track) => ({ ...track, automation: replaceAt(track.automation ?? [], li, { ...lane, ref: verb.ref, param: verb.param }) }));
            return { next, inverse: { kind: 'setAutomationLaneTarget', laneId: verb.laneId, ref: lane.ref, param: lane.param } };
        }
        case 'setAutomationLaneInterp': {
            const { ti, li, lane } = locateLane(arr, verb.laneId);
            if (verb.interp !== 'Discrete' && verb.interp !== 'Linear') fail('only Discrete and Linear automation are playable in this build');
            const next = mapTrack(arr, ti, (track) => ({ ...track, automation: replaceAt(track.automation ?? [], li, withOptional(lane, 'interp', verb.interp === 'Discrete' ? undefined : verb.interp)) }));
            return { next, inverse: { kind: 'setAutomationLaneInterp', laneId: verb.laneId, interp: lane.interp ?? 'Discrete' } };
        }
    }
}

export function applyVerbs(arr: Arrangement, verbs: Verb[]): { next: Arrangement; inverse: Verb[] } {
    let next = arr;
    const inverse: Verb[] = [];
    for (const verb of verbs) {
        const result = applyVerb(next, verb);
        next = result.next;
        inverse.unshift(result.inverse);
    }
    return { next, inverse };
}
