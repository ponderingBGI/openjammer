import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack, AutomationLane, AutomationPoint, MidiSource, SongTempo } from './types';
import type { Verb } from './verbs';
import { descriptorForLane, evaluateAutomation, thinAutomationPoints } from './automation';
import { loosened, swung } from './feel';
import { hearsOthers } from './groups';
import { heardOf, partOf, roundsOf, tickInSource, windowOf, wrap } from './rounds';
import { replaceInLine } from './lines';
import { withTakes } from './takes';
import { sectionSpans } from './sections';
import { bendsAlong } from './bendsAlong';
import { begun, type Strip } from './strips';
import { throughOn } from './through';
import { arrangementLengthTicks, barEnd, sourceDelta, timebase } from './time';
import type { CutBuffer } from '../store/clipboardStore';

/** A note that made room for another, as it was before and is now; gone where there is no `after`. */
export interface GaveWay { sourceId: string; before: ArrangementNote; after?: ArrangementNote }

/** A strip of a source that a take wrote on, as it was before and is now. */
export interface Bent { sourceId: string; strip: Strip; before?: MidiSource[Strip]; after: MidiSource[Strip] }

/** The tempos of a song that a take brought its own into. */
export interface TurnedTempo { before: SongTempo[]; after: SongTempo[] }

export interface OpResult { gaveWay?: GaveWay[]; bent?: Bent[]; turnedTempo?: TurnedTempo; verbs: Verb[]; selectedClipIds?: string[]; selectedNoteIds?: string[]; skipped?: string[]; rejected?: string }

export const EDIT_OPS = [
    'createClip', 'addMarker', 'moveClips', 'trimClip', 'splitAt', 'duplicateClips', 'deleteClips', 'setGrid', 'nudge', 'deleteTime', 'insertTime', 'moveTime', 'addSection',
    'cutSelection', 'copySelection', 'paste', 'pasteRepeat', 'selectRange', 'deleteRange', 'slipClip', 'splitRange', 'duplicateRange',
    'drawNote', 'moveNotes', 'copyNotes', 'resizeNotes', 'eraseNotes', 'splitNotes', 'setVelocity', 'transposeNotes', 'quantizeNotes',
    'setAutomationPoints', 'moveAutomationPoints', 'setAutomationRange', 'thinAutomation',
    'setTrackGain', 'setTrackPan', 'addAutomationPoint', 'addAutomationPoints', 'setLaneState',
    'armTrack', 'setClick', 'setCountIn', 'record',
] as const;

export type TimelineOp =
    | { op: 'createClip'; trackId: string; startTick: number; lengthTick: number; name?: string }
    | { op: 'addMarker'; atTick: number; name?: string }
    | { op: 'moveClips'; clipIds: string[]; deltaTick: number; toTrackId?: string; ripple?: boolean }
    | { op: 'trimClip'; clipIds: string[]; edge: 'start' | 'end'; atTick: number }
    | { op: 'splitAt'; clipIds: string[]; atTick: number }
    | { op: 'duplicateClips'; clipIds: string[]; deltaTick: number }
    | { op: 'deleteClips'; clipIds: string[]; ripple?: boolean }
    | { op: 'setGrid'; grid: string }
    | { op: 'nudge'; clipIds: string[]; amount: number; direction: -1 | 1 }
    // Without `trackIds` it is the whole song.
    | { op: 'deleteTime'; fromTick: number; toTick: number; trackIds?: string[] }
    | { op: 'insertTime'; atTick: number; durationTick: number; trackIds?: string[] }
    | { op: 'moveTime'; fromTick: number; toTick: number; atTick: number; copy?: boolean; trackIds?: string[] }
    | { op: 'addSection'; fromTick: number; toTick: number; name?: string }
    | { op: 'cutSelection' }
    | { op: 'copySelection' }
    | { op: 'paste'; atTick?: number; times?: number; toTrackIds?: string[] }
    | { op: 'pasteRepeat'; times?: number }
    | { op: 'selectRange'; fromTick: number; toTick: number; trackIds: string[] }
    | { op: 'deleteRange'; fromTick: number; toTick: number; trackIds: string[] }
    | { op: 'slipClip'; clipIds: string[]; deltaTick: number }
    | { op: 'splitRange'; fromTick: number; toTick: number; trackIds: string[] }
    | { op: 'duplicateRange'; fromTick: number; toTick: number; trackIds: string[] }
    | { op: 'drawNote'; clipId: string; note: NoteInput; overlap?: NoteOverlapPolicy }
    | { op: 'moveNotes'; noteIds: string[]; deltaTick?: number; deltaPitch?: number }
    | { op: 'copyNotes'; noteIds: string[]; deltaTick?: number; deltaPitch?: number }
    | { op: 'resizeNotes'; noteIds: string[]; edge: 'start' | 'end'; deltaTick?: number; at?: number; mode?: 'relative' | 'absolute' }
    | { op: 'eraseNotes'; noteIds?: string[]; range?: NoteRange }
    | { op: 'splitNotes'; noteIds: string[]; atTick: number; minLengthTick?: number }
    | { op: 'setVelocity'; noteIds: string[]; mode: 'delta' | 'set' | 'ramp'; amount?: number; from?: number; to?: number; smush?: boolean }
    | { op: 'transposeNotes'; noteIds: string[]; semitones: number }
    | { op: 'quantizeNotes'; targets: string[]; grid: number; endGrid?: number; snapStart?: boolean; snapEnd?: boolean; strength?: number; swing?: number; threshold?: number; position?: number }
    | { op: 'setAutomationPoints'; laneId: string; points: AutomationPoint[] }
    | { op: 'moveAutomationPoints'; laneId: string; ticks: number[]; deltaTick?: number; deltaValue?: number; push?: boolean }
    | { op: 'setAutomationRange'; laneId: string; fromTick: number; toTick: number; points: AutomationPoint[]; factor?: number }
    | { op: 'thinAutomation'; laneId: string; factor?: number }
    | { op: 'setTrackGain'; trackId: string; gainDb: number }
    | { op: 'setTrackPan'; trackId: string; pan: number }
    | { op: 'addAutomationPoint'; laneId: string; point: AutomationPoint }
    | { op: 'addAutomationPoints'; laneId: string; points: AutomationPoint[] }
    | { op: 'setLaneState'; laneId: string; state: 'Off' | 'Play' }
    | { op: 'armTrack'; trackId: string; armed: boolean }
    | { op: 'setClick'; on: boolean }
    | { op: 'setCountIn'; bars: 0 | 1 | 2 }
    | { op: 'record'; action: 'start' | 'stop' };

export interface NoteInput { tick: number; durTick: number; pitch: number; vel?: number; id?: string }
export type NoteOverlapPolicy = 'relax' | 'reject' | 'replace' | 'truncate-existing' | 'truncate-addition' | 'extend';
export interface NoteRange { fromTick: number; toTick: number; minPitch?: number; maxPitch?: number; sourceId?: string }

interface LocatedNote { sourceId: string; source: MidiSource; note: ArrangementNote; index: number }

/** Draw-tool operation: one empty MIDI source and its timeline window, undone atomically. */
export function createClip(
    arrangement: Arrangement,
    trackId: string,
    startTick: number,
    lengthTick: number,
    mintId: (prefix: string) => string,
    named?: string,
): OpResult {
    const track = arrangement.tracks.find((item) => (item.id ?? item.ref) === trackId);
    if (!track) return { verbs: [], rejected: `no track "${trackId}"` };
    if (track.shared) return { verbs: [], rejected: 'an effect that tracks share takes no clips: it is given a part of their sound' };
    if (!Number.isFinite(startTick) || startTick < 0) return { verbs: [], rejected: 'clip start must be zero or greater' };
    if (!Number.isFinite(lengthTick) || lengthTick < 1) return { verbs: [], rejected: 'clip length must be at least one tick' };
    const sourceId = mintId('src:midi');
    const clipId = mintId('clip');
    const name = named ?? track.name ?? 'Clip';
    return {
        verbs: [{
            kind: 'compound',
            verbs: [
                { kind: 'addSource', source: { id: sourceId, kind: 'midi', name, notes: [], lengthTick } },
                { kind: 'addClip', trackId, clip: { id: clipId, sourceId, startTick, lengthTick, ...(named ? { name: named } : {}) } },
            ],
        }],
        selectedClipIds: [clipId],
    };
}

/** One marker path for ruler, keyboard, command palette, and agent edits. */
export function addMarker(arrangement: Arrangement, atTick: number, mintId: (prefix: string) => string, name?: string): OpResult {
    if (!Number.isFinite(atTick) || atTick < 0) return { verbs: [], rejected: 'marker tick must be zero or greater' };
    const markerNumber = (arrangement.locations ?? []).filter((location) => location.kind === 'mark').length + 1;
    return {
        verbs: [{ kind: 'addLocation', index: arrangement.locations?.length ?? 0, location: { id: mintId('location'), name: name?.trim() || `Marker ${markerNumber}`, kind: 'mark', startTick: Math.round(atTick) } }],
    };
}

/** A stretch of the song gets a name. What it lay in ends where it begins, and what lay in it goes. */
export function addSection(arrangement: Arrangement, fromTick: number, toTick: number, mintId: (prefix: string) => string, name?: string): OpResult {
    if (!(fromTick >= 0) || !(toTick > fromTick)) return { verbs: [], rejected: 'a section needs a stretch of the song' };
    const [from, to] = [Math.round(fromTick), Math.round(toTick)];
    const locations = arrangement.locations ?? [];
    const verbs = sectionSpans(locations, arrangementLengthTicks(arrangement)).flatMap(({ location: { id, startTick, endTick, locked }, toTick: end }): Verb[] => {
        if (locked || !id || end <= from || startTick >= to) return [];
        if (startTick < from) return [{ kind: 'moveLocation', locationId: id, startTick, endTick: from }];
        return end > to ? [{ kind: 'moveLocation', locationId: id, startTick: to, endTick }] : [{ kind: 'removeLocation', locationId: id }];
    });
    const gone = verbs.filter(({ kind }) => kind === 'removeLocation').length;
    const count = locations.filter(({ kind }) => kind === 'section').length + 1;
    const id = mintId('location');
    return { verbs: [...verbs, { kind: 'addLocation', index: locations.length - gone, location: { id, name: name?.trim() || `Section ${count}`, kind: 'section', startTick: from, endTick: to } }] };
}

/**
 * `I` / `O` set one loop edge from the playhead. The other edge follows so the
 * range is always at least one grid unit long and never starts below zero —
 * otherwise `I`/`O` at tick 0 emits `startTick: -1` and `applyVerb` throws
 * "location cannot start below zero" as an uncaught page error mid-set.
 */
export function loopRangeForEdge(
    current: { startTick?: number; endTick?: number } | undefined,
    tick: number,
    edge: 'in' | 'out',
    gridUnitTicks: number,
): { startTick: number; endTick: number } {
    const unit = Math.max(1, Math.round(Number.isFinite(gridUnitTicks) ? gridUnitTicks : 1) || 1);
    const at = Math.max(0, Math.round(Number.isFinite(tick) ? tick : 0));
    if (edge === 'in') {
        const startTick = at;
        return { startTick, endTick: Math.max(startTick + unit, Math.round(current?.endTick ?? 0)) };
    }
    const endTick = Math.max(unit, at);
    return { startTick: Math.max(0, Math.min(Math.round(current?.startTick ?? 0), endTick - unit)), endTick };
}

interface NoteCacheEntry {
    readonly byId: Map<string, LocatedNote>;
    readonly missing: Set<string>;
}

const noteCache = new WeakMap<NonNullable<Arrangement['sources']>, NoteCacheEntry>();

function noteCacheOf(sources: NonNullable<Arrangement['sources']>): NoteCacheEntry {
    let entry = noteCache.get(sources);
    if (!entry) {
        entry = { byId: new Map(), missing: new Set() };
        noteCache.set(sources, entry);
    }
    return entry;
}

/** Resolve a batch of note IDs in at most one early-exit pass over sources, caching discovered locations. */
function findNotes(arrangement: Arrangement, noteIds: readonly string[]): LocatedNote[] {
    const sources = arrangement.sources;
    if (!sources || noteIds.length === 0) return [];
    const cache = noteCacheOf(sources);
    const unresolved = new Set<string>();
    for (let i = 0; i < noteIds.length; i++) {
        const id = noteIds[i]!;
        const hit = cache.byId.get(id);
        if (hit) {
            if (hit.source.notes[hit.index] === hit.note && hit.note.id === id) continue;
            cache.byId.delete(id);
            cache.missing.clear();
        } else if (cache.missing.has(id)) {
            continue;
        }
        unresolved.add(id);
    }
    if (unresolved.size > 0) {
        outer: for (const sourceId in sources) {
            const source = sources[sourceId]!;
            if (source.kind !== 'midi') continue;
            const notes = source.notes;
            for (let index = 0; index < notes.length; index++) {
                const note = notes[index]!;
                const id = note.id;
                if (id !== undefined && unresolved.has(id)) {
                    cache.byId.set(id, { sourceId, source, note, index });
                    unresolved.delete(id);
                    if (unresolved.size === 0) break outer;
                }
            }
        }
        for (const id of unresolved) cache.missing.add(id);
    }
    const found: LocatedNote[] = [];
    for (let i = 0; i < noteIds.length; i++) {
        const hit = cache.byId.get(noteIds[i]!);
        if (hit) found.push(hit);
    }
    return found;
}

function findNote(arrangement: Arrangement, noteId: string): LocatedNote | undefined {
    const sources = arrangement.sources;
    if (!sources) return undefined;
    const cache = noteCacheOf(sources);
    const hit = cache.byId.get(noteId);
    if (hit) {
        if (hit.source.notes[hit.index] === hit.note && hit.note.id === noteId) return hit;
        cache.byId.delete(noteId);
        cache.missing.clear();
    } else if (cache.missing.has(noteId)) {
        return undefined;
    }
    for (const sourceId in sources) {
        const source = sources[sourceId]!;
        if (source.kind !== 'midi') continue;
        const notes = source.notes;
        for (let index = 0; index < notes.length; index++) {
            const note = notes[index]!;
            if (note.id === noteId) {
                const located: LocatedNote = { sourceId, source, note, index };
                cache.byId.set(noteId, located);
                return located;
            }
        }
    }
    cache.missing.add(noteId);
    return undefined;
}

interface TrackLookupIndex {
    readonly length: number;
    readonly trackIndexById: Map<string, number>;
    readonly trackIndexByRef: WeakMap<ArrangementTrack, number>;
    readonly clipById: Map<string, { clip: ArrangementClip; track: ArrangementTrack; trackIndex: number }>;
    readonly clipsBySource: Map<string, ArrangementClip[]>;
    readonly laneById: Map<string, { track: ArrangementTrack; lane: AutomationLane }>;
}

const trackLookupCache = new WeakMap<readonly ArrangementTrack[], TrackLookupIndex>();

function trackLookup(tracks: readonly ArrangementTrack[]): TrackLookupIndex {
    let cached = trackLookupCache.get(tracks);
    if (!cached || cached.length !== tracks.length) {
        const trackIndexById = new Map<string, number>();
        const trackIndexByRef = new WeakMap<ArrangementTrack, number>();
        const clipById = new Map<string, { clip: ArrangementClip; track: ArrangementTrack; trackIndex: number }>();
        const clipsBySource = new Map<string, ArrangementClip[]>();
        const laneById = new Map<string, { track: ArrangementTrack; lane: AutomationLane }>();
        for (let ti = 0; ti < tracks.length; ti++) {
            const track = tracks[ti]!;
            if (track.id !== undefined && !trackIndexById.has(track.id)) trackIndexById.set(track.id, ti);
            trackIndexByRef.set(track, ti);
            const clips = track.clips;
            for (let ci = 0; ci < clips.length; ci++) {
                const clip = clips[ci]!;
                if (clip.id !== undefined && !clipById.has(clip.id)) clipById.set(clip.id, { clip, track, trackIndex: ti });
                let list = clipsBySource.get(clip.sourceId);
                if (!list) clipsBySource.set(clip.sourceId, (list = []));
                list.push(clip);
            }
            const lanes = track.automation;
            if (lanes) {
                for (let li = 0; li < lanes.length; li++) {
                    const lane = lanes[li]!;
                    if (lane.id !== undefined && !laneById.has(lane.id)) laneById.set(lane.id, { track, lane });
                }
            }
        }
        cached = { length: tracks.length, trackIndexById, trackIndexByRef, clipById, clipsBySource, laneById };
        trackLookupCache.set(tracks, cached);
    }
    return cached;
}

function sourceForClip(arrangement: Arrangement, clipId: string): { clip: ArrangementClip; source: MidiSource } | undefined {
    const found = findClip(arrangement, clipId);
    if (!found) return undefined;
    const source = arrangement.sources?.[found.clip.sourceId];
    return source?.kind === 'midi' ? { clip: found.clip, source } : undefined;
}

const overlaps = (a: Pick<ArrangementNote, 'tick' | 'durTick'>, b: Pick<ArrangementNote, 'tick' | 'durTick'>) =>
    a.tick < b.tick + b.durTick && b.tick < a.tick + a.durTick;

/** BC-30 rule B: the pointer gesture floor; not a model validation rule. */
export const noteDragFloor = (ppq: number) => Math.max(1, Math.ceil(ppq / 128));

function validNote(note: NoteInput): string | undefined {
    if (!Number.isFinite(note.tick) || note.tick < 0) return 'note tick must be zero or greater';
    if (!Number.isFinite(note.durTick) || note.durTick < 1) return 'note duration must be at least one tick';
    if (!Number.isInteger(note.pitch) || note.pitch < 0 || note.pitch > 127) return 'note pitch must be an integer from 0 to 127';
    if (note.vel !== undefined && (!Number.isInteger(note.vel) || note.vel < 0 || note.vel > 127)) return 'note velocity must be an integer from 0 to 127';
    return undefined;
}

const findClip = (arrangement: Arrangement, clipId: string) => trackLookup(arrangement.tracks).clipById.get(clipId);

/** A clip of notes gets its own copy of them, so that an edit in it is heard nowhere else. */
export function ownNotes(source: MidiSource, clip: Pick<ArrangementClip, 'id' | 'sourceStart'>, mintId: (prefix: string) => string): Verb[] {
    const own: MidiSource = { ...source, id: mintId('src:midi'), notes: source.notes.map((note) => ({ ...note, id: mintId('note') })) };
    return [{ kind: 'addSource', source: own }, { kind: 'setClipSource', clipId: clip.id!, sourceId: own.id, sourceStart: clip.sourceStart }];
}

/** What is cut off a loop is there to be played otherwise, as a fill is: it gets its own notes. */
function ownIfLoop(arrangement: Arrangement, loop: ArrangementClip, part: ArrangementClip, mintId: (prefix: string) => string): Verb[] {
    const source = arrangement.sources?.[loop.sourceId];
    return loop.round && source?.kind === 'midi' ? ownNotes(source, part, mintId) : [];
}

/** A loop as a clip that says every note it plays, for an edit that is for one time of it only. */
export function writtenOut(arrangement: Arrangement, clip: ArrangementClip, mintId: (prefix: string) => string): Verb[] {
    const source = arrangement.sources?.[clip.sourceId];
    if (!clip.round || source?.kind !== 'midi') return [];
    const rounds = roundsOf(clip);
    const notes = source.notes.flatMap((note) => heardOf(note, clip, rounds).map(({ tick, endTick }) => ({ ...note, id: mintId('note'), tick: tick - clip.startTick, durTick: endTick - tick })));
    // What bends its notes is said for every round too.
    const { bend, wheel, ...plain } = source;
    const start = clip.sourceStart ?? 0;
    const strips = begun({ bend, wheel }, ...rounds.map(({ origin, from, to }) => ({ from: start + from - origin, to: start + to - origin, at: from - clip.startTick })));
    const own: MidiSource = { ...plain, ...strips, id: mintId('src:midi'), notes: notes.sort((a, b) => a.tick - b.tick), lengthTick: clip.lengthTick };
    return [
        { kind: 'addSource', source: own },
        { kind: 'setClipSource', clipId: clip.id!, sourceId: own.id },
        { kind: 'setClipWindow', clipId: clip.id!, round: undefined, into: undefined },
    ];
}

/** BC-19: move source contents beneath an unchanged timeline window. */
export function slipClips(arrangement: Arrangement, clipIds: readonly string[], deltaTick: number): OpResult {
    const verbs: Verb[] = [];
    const skipped: string[] = [];
    for (const id of clipIds) {
        const found = findClip(arrangement, id);
        if (!found || found.clip.locked) { skipped.push(id); continue; }
        const { clip } = found;
        // A loop turns under its window; what plays once ends where its source begins.
        if (clip.round) verbs.push({ kind: 'setClipWindow', clipId: id, into: wrap((clip.into ?? 0) + deltaTick, clip.round) });
        else verbs.push({ kind: 'setClipWindow', clipId: id, sourceStart: Math.max(0, (clip.sourceStart ?? 0) + sourceDelta(arrangement, clip.sourceId, clip.startTick, deltaTick)) });
    }
    return { verbs, skipped };
}

/** BC-25 range delete: remove only the selected spans, preserving both outside pieces. */
export function deleteRange(arrangement: Arrangement, fromTick: number, toTick: number, trackIds: readonly string[], mint: (prefix: string) => string): OpResult {
    const from = Math.max(0, Math.min(fromTick, toTick));
    const to = Math.max(from, Math.max(fromTick, toTick));
    if (to <= from) return { verbs: [] };
    const scope = new Set(trackIds);
    const verbs: Verb[] = [];
    for (const track of arrangement.tracks) {
        const trackId = track.id ?? track.ref;
        if (!scope.has(trackId)) continue;
        for (const clip of track.clips) {
            if (!clip.id) continue;
            const end = clip.startTick + clip.lengthTick;
            if (end <= from || clip.startTick >= to) continue;
            verbs.push({ kind: 'removeClip', clipId: clip.id });
            if (clip.startTick < from) verbs.push({ kind: 'addClip', trackId, clip: { ...partOf(arrangement, clip, clip.startTick, from), id: mint('clip') } });
            if (end > to) verbs.push({ kind: 'addClip', trackId, clip: { ...partOf(arrangement, clip, to, end), id: mint('clip') } });
        }
        for (const lane of track.automation ?? []) verbs.push(...replaceInLine(lane, from, to));
    }
    return { verbs };
}

/** BC-20: partition clips at both range edges without removing the middle. */
export function splitRange(arrangement: Arrangement, fromTick: number, toTick: number, trackIds: readonly string[], mint: (prefix: string) => string): OpResult {
    const from = Math.max(0, Math.min(fromTick, toTick));
    const to = Math.max(from, Math.max(fromTick, toTick));
    const scope = new Set(trackIds);
    const verbs: Verb[] = [];
    const selectedClipIds: string[] = [];
    for (const track of arrangement.tracks) {
        const trackId = track.id ?? track.ref;
        if (!scope.has(trackId)) continue;
        for (const clip of track.clips) {
            if (!clip.id) continue;
            const end = clip.startTick + clip.lengthTick;
            const edges = [from, to].filter((edge) => edge > clip.startTick && edge < end);
            if (!edges.length) continue;
            verbs.push({ kind: 'removeClip', clipId: clip.id });
            const boundaries = [clip.startTick, ...edges, end];
            for (let index = 0; index < boundaries.length - 1; index++) {
                const startTick = boundaries[index]!;
                const id = mint('clip');
                const part = { ...partOf(arrangement, clip, startTick, boundaries[index + 1]!), id };
                verbs.push({ kind: 'addClip', trackId, clip: part });
                if (startTick >= from && boundaries[index + 1]! <= to) verbs.push(...ownIfLoop(arrangement, clip, part, mint));
                selectedClipIds.push(id);
            }
        }
    }
    return { verbs, selectedClipIds };
}

interface PasteOptions {
    atTick: number;
    targetTrackIds: readonly string[];
    focusedClipId?: string | null;
    times?: number;
    repeatOffset?: number;
    spacingTick?: number;
    consume?: 'all' | 'clips' | 'notes';
    /** The tracks are all there are from the first one on: what was taken keeps the tracks between. Else it goes on them one after the other. */
    spaced?: boolean;
    mint: (prefix: string) => string;
}

/** BC-28/29: typed, per-destination clipboard consumption with uniform iteration spacing. */
export function pasteCutBuffer(arrangement: Arrangement, buffer: CutBuffer, options: PasteOptions): OpResult {
    const times = Math.max(1, Math.floor(options.times ?? 1));
    const repeatOffset = options.repeatOffset ?? 0;
    const duration = Math.max(1, options.spacingTick ?? buffer.durationTick);
    const consume = options.consume ?? 'all';
    const verbs: Verb[] = [];
    const selectedClipIds: string[] = [];
    const selectedNoteIds: string[] = [];
    const targets = options.targetTrackIds.map((id) => arrangement.tracks.find((track) => (track.id ?? track.ref) === id)).filter((track): track is NonNullable<typeof track> => Boolean(track));

    if (consume !== 'clips' && options.focusedClipId) {
        const focused = findClip(arrangement, options.focusedClipId);
        const source = focused && arrangement.sources?.[focused.clip.sourceId];
        if (focused && source?.kind === 'midi') {
            const focusedTrackId = focused.track.id ?? focused.track.ref;
            const notes = buffer.buckets.filter((bucket) => bucket.sourceTrackId === focusedTrackId).flatMap((bucket) => bucket.notes);
            for (let iteration = 0; iteration < times; iteration++) for (const note of notes) {
                const id = options.mint('note');
                const tick = tickInSource(focused.clip, options.atTick + repeatOffset + iteration * duration + note.offsetTick);
                if (tick < 0) continue;
                verbs.push({ kind: 'addNote', sourceId: source.id, index: source.notes.length + selectedNoteIds.length, note: { id, tick, durTick: note.durTick, pitch: note.pitch, vel: note.vel } });
                selectedNoteIds.push(id);
            }
        }
        if (consume === 'notes') return { verbs, selectedNoteIds };
    }

    const first = options.atTick + repeatOffset;
    const behind = first + times * duration;
    const starts = Array.from({ length: times }, (_, nth) => first + nth * duration);
    const trackAt = (below: number, nth: number) => targets[options.spaced ? below : nth];
    // A stretch of time comes with its silence: what is there makes room, of a line of a dial as much as is put.
    if (buffer.stretch) {
        const under = buffer.stretch.below.flatMap((below, nth) => trackAt(below, nth)?.id ?? []);
        verbs.push(...deleteRange(arrangement, first, behind, under, options.mint).verbs.filter(({ kind }) => kind === 'removeClip' || kind === 'addClip'));
    }
    buffer.buckets.forEach((bucket, at) => {
        const target = trackAt(bucket.below, buffer.stretch?.below.indexOf(bucket.below) ?? at);
        if (!target) return;
        const trackId = target.id ?? target.ref;
        for (const start of starts) for (const { offsetTick, ...clip } of bucket.clips) {
            const id = options.mint('clip');
            verbs.push({ kind: 'addClip', trackId, clip: { ...copyOn(clip, bucket.sourceTrackId, trackId), id, startTick: start + offsetTick } });
            selectedClipIds.push(id);
        }
        if (consume === 'clips') return;
        // Each line's own points: on another track, for the line that stands in the same place.
        const lines = target.automation ?? [];
        for (const sourceLaneId of new Set(bucket.automationPoints.map((point) => point.sourceLaneId))) {
            const points = bucket.automationPoints.filter((point) => point.sourceLaneId === sourceLaneId);
            const line = lines.find(({ id }) => id === sourceLaneId) ?? (trackId === bucket.sourceTrackId ? undefined : lines[points[0]!.line]);
            if (!line?.id) continue;
            const put = starts.flatMap((start) => points.map(({ offsetTick, value }) => ({ tick: start + offsetTick, value })));
            if (buffer.stretch) verbs.push(...replaceInLine(line, first, behind, put));
            else verbs.push(...put.map((point): Verb => ({ kind: 'setAutomationPoint', laneId: line.id!, point })));
        }
    });
    return { verbs, selectedClipIds, selectedNoteIds };
}

/** Whether the tracks `lanes` below these, or the last one, take clips: what plays the sound of others does not. */
function takeClips(arrangement: Arrangement, tracks: readonly ArrangementTrack[], lanes: number): boolean {
    const last = arrangement.tracks.length - 1;
    const indexByRef = trackLookup(arrangement.tracks).trackIndexByRef;
    return tracks.every((track) => {
        const at = indexByRef.get(track) ?? arrangement.tracks.indexOf(track);
        const there = arrangement.tracks[Math.max(0, Math.min(last, at + lanes))];
        return there === track || (there !== undefined && !hearsOthers(arrangement.tracks, there.id ?? there.ref));
    });
}

/** A copy of a clip on the track `to`, through effects like its own there. */
export function copyOn<T extends Pick<ArrangementClip, 'through' | 'copiedThrough'>>(clip: T, from: string, to: string): T {
    const copy = structuredClone(clip);
    if (copy.through && from !== to) {
        copy.copiedThrough = copy.through;
        copy.through = throughOn(copy.through, from, to);
    }
    return copy;
}

export function moveClips(arrangement: Arrangement, clipIds: readonly string[], deltaTick: number, options: { toTrackId?: string; ripple?: boolean } = {}): OpResult {
    const idx = trackLookup(arrangement.tracks);
    const found = withTakes(arrangement, clipIds).map((id) => idx.clipById.get(id)).filter((item): item is NonNullable<typeof item> => Boolean(item));
    const movable = found.filter(({ clip }) => !clip.locked);
    if (!movable.length) return { verbs: [], skipped: [...clipIds] };
    const clampedDelta = Math.max(deltaTick, -Math.min(...movable.map(({ clip }) => clip.startTick)));
    const primarySourceIndex = clipIds[0] !== undefined ? (idx.clipById.get(clipIds[0])?.trackIndex ?? -1) : -1;
    const primaryTargetIndex = options.toTrackId ? (idx.trackIndexById.get(options.toTrackId) ?? -1) : primarySourceIndex;
    const wanted = primaryTargetIndex >= 0 && primarySourceIndex >= 0 ? primaryTargetIndex - primarySourceIndex : 0;
    const trackDelta = takeClips(arrangement, movable.map(({ track }) => track), wanted) ? wanted : 0;
    const verbs: Verb[] = movable.map(({ clip, trackIndex }) => {
        const destination = arrangement.tracks[Math.max(0, Math.min(arrangement.tracks.length - 1, trackIndex + trackDelta))];
        return { kind: 'moveClip', clipId: clip.id!, startTick: clip.startTick + clampedDelta, trackId: destination?.id };
    });
    // What comes later goes along in time, and stays on its own track.
    if (options.ripple && clampedDelta !== 0) {
        const moving = new Set(movable.map(({ clip }) => clip.id));
        const seenTracks = new Set<number>();
        const threshold = Math.min(...movable.map(({ clip }) => clip.startTick));
        for (const { trackIndex } of movable) seenTracks.add(trackIndex);
        const orderedTracks = [...seenTracks].sort((a, b) => a - b);
        for (const ti of orderedTracks) {
            const track = arrangement.tracks[ti]!;
            for (const clip of track.clips) if (!moving.has(clip.id) && clip.startTick >= threshold) verbs.push({ kind: 'moveClip', clipId: clip.id!, startTick: Math.max(0, clip.startTick + clampedDelta) });
        }
    }
    return { verbs, skipped: found.filter(({ clip }) => clip.locked).map(({ clip }) => clip.id!) };
}

/** What makes `part` of a clip: its window, and the line of its gain with it. */
export function windowed(clip: ArrangementClip, part: ArrangementClip): Verb[] {
    const window: Verb = { kind: 'setClipWindow', clipId: clip.id!, ...windowOf(part) };
    if (!clip.envelope) return [window];
    const line: Verb = { kind: 'setClipEnvelope', clipId: clip.id!, envelope: part.envelope };
    // No point ever lies behind the clip's end, on the way there or back.
    return part.lengthTick < clip.lengthTick ? [line, window] : [window, line];
}

export function trimClip(arrangement: Arrangement, clipIds: readonly string[], edge: 'start' | 'end', atTick: number): OpResult {
    const verbs: Verb[] = [];
    const skipped: string[] = [];
    for (const id of clipIds) {
        const found = findClip(arrangement, id);
        if (!found || found.clip.locked) { skipped.push(id); continue; }
        const { clip } = found;
        if (edge === 'start') {
            const end = clip.startTick + clip.lengthTick;
            let startTick = Math.max(0, Math.min(end - 1, atTick));
            const sourceAt = (tick: number) => (clip.sourceStart ?? 0) + sourceDelta(arrangement, clip.sourceId, clip.startTick, tick - clip.startTick);
            // Before its source there is nothing to show, and what it holds must not slide in time. A loop has no such end.
            if (!clip.round && sourceAt(startTick) < 0) {
                const perTick = (sourceAt(clip.startTick) - sourceAt(startTick)) / (clip.startTick - startTick);
                startTick = Math.ceil(clip.startTick - (clip.sourceStart ?? 0) / perTick);
            }
            const part = partOf(arrangement, clip, startTick, end);
            verbs.push(...windowed(clip, { ...part, sourceStart: Math.max(0, part.sourceStart ?? 0) }));
        } else {
            // Past its last note there is room for more.
            const endTick = Math.max(clip.startTick + 1, atTick);
            verbs.push(...windowed(clip, partOf(arrangement, clip, clip.startTick, endTick)));
        }
    }
    return { verbs, skipped };
}

/** How far a clip of notes can grow: up to the next one on its layer. A loop is as long as its rounds. */
export function roomOf(arrangement: Arrangement, clip: ArrangementClip): number {
    const end = clip.startTick + clip.lengthTick;
    if (clip.round || clip.locked) return end;
    const beside = (clip.id !== undefined ? findClip(arrangement, clip.id)?.track.clips : arrangement.tracks.find((track) => track.clips.includes(clip))?.clips) ?? [];
    let limit = Infinity;
    const layer = clip.layerIndex ?? 0;
    for (let i = 0; i < beside.length; i++) {
        const item = beside[i]!;
        if (item.id !== clip.id && (item.layerIndex ?? 0) === layer && item.startTick >= end && item.startTick < limit) limit = item.startTick;
    }
    return limit;
}

export function splitAt(arrangement: Arrangement, clipIds: readonly string[], atTick: number, mintId: (prefix: string) => string): OpResult {
    const verbs: Verb[] = [];
    const selectedClipIds: string[] = [];
    for (const id of clipIds) {
        const found = findClip(arrangement, id);
        if (!found || found.clip.locked) continue;
        const { clip } = found;
        if (!(atTick > clip.startTick && atTick < clip.startTick + clip.lengthTick)) continue;
        // A fade is at the clip's own end: at the cut each half gets a new one.
        const left: ArrangementClip = { ...clip, id: mintId('clip'), fadeOut: undefined };
        const right: ArrangementClip = { ...clip, id: mintId('clip'), fadeIn: undefined };
        verbs.push({ kind: 'splitClip', clipId: id, atTick, left, right });
        verbs.push(...ownIfLoop(arrangement, clip, { ...partOf(arrangement, clip, atTick, clip.startTick + clip.lengthTick), id: right.id }, mintId));
        // Behind the cut alone: what is done next is for one of the halves, not for both again.
        selectedClipIds.push(right.id!);
    }
    return { verbs, selectedClipIds };
}

export function duplicateClips(arrangement: Arrangement, clipIds: readonly string[], deltaTick: number, mintId: (prefix: string) => string, toTrackId?: string): OpResult {
    const verbs: Verb[] = [];
    const selectedClipIds: string[] = [];
    const idx = trackLookup(arrangement.tracks);
    const sourceTrackIndex = clipIds[0] !== undefined ? (idx.clipById.get(clipIds[0])?.trackIndex ?? -1) : -1;
    const targetTrackIndex = toTrackId ? (idx.trackIndexById.get(toTrackId) ?? -1) : sourceTrackIndex;
    const all = withTakes(arrangement, clipIds).flatMap((id) => idx.clipById.get(id) ?? []);
    const wanted = targetTrackIndex - sourceTrackIndex;
    const trackDelta = takeClips(arrangement, all.map(({ track }) => track), wanted) ? wanted : 0;
    for (const found of all) {
        const destination = arrangement.tracks[Math.max(0, Math.min(arrangement.tracks.length - 1, found.trackIndex + trackDelta))] ?? found.track;
        const clip = copyOn(found.clip, found.track.id!, destination.id!);
        clip.id = mintId('clip');
        clip.startTick = Math.max(0, clip.startTick + deltaTick);
        verbs.push({ kind: 'addClip', trackId: destination.id!, clip });
        selectedClipIds.push(clip.id);
    }
    return { verbs, selectedClipIds };
}

export function deleteClips(arrangement: Arrangement, clipIds: readonly string[], ripple = false): OpResult {
    const found = clipIds.map((id) => findClip(arrangement, id)).filter((item): item is NonNullable<typeof item> => Boolean(item));
    const verbs: Verb[] = found.map(({ clip }) => ({ kind: 'removeClip', clipId: clip.id! }));
    if (ripple && found.length) {
        const from = Math.min(...found.map(({ clip }) => clip.startTick));
        const to = Math.max(...found.map(({ clip }) => clip.startTick + clip.lengthTick));
        const deleted = new Set(clipIds);
        for (const { track } of found) for (const clip of track.clips) if (clip.id && !deleted.has(clip.id) && clip.startTick >= to) verbs.push({ kind: 'moveClip', clipId: clip.id, startTick: clip.startTick - (to - from) });
    }
    return { verbs };
}

export function nudge(arrangement: Arrangement, clipIds: readonly string[], amount: number, direction: -1 | 1): OpResult {
    return moveClips(arrangement, clipIds, amount * direction);
}

/** Whether `trackIds` are all that sounds in the song. Marks, sections and the loop belong to the whole of it: they go along when all of it does. A song beside it is no part of it. */
export const wholeSong = (arrangement: Arrangement, trackIds: readonly string[]) => arrangement.tracks.every((track) => track.aside || !(track.clips.length || track.automation?.length) || trackIds.includes(track.id!));

/** The tracks time goes through when all of the song is meant. A finished song beside it, to compare with, stays where it is. */
export const songTracks = (arrangement: Arrangement): string[] => arrangement.tracks.filter((track) => !track.aside).map((track) => track.id ?? track.ref);

export function deleteTime(arrangement: Arrangement, fromTick: number, toTick: number, trackIds = songTracks(arrangement)): OpResult {
    if (!(toTick > fromTick)) return { verbs: [] };
    return { verbs: [{ kind: 'removeTime', atTick: fromTick, durationTick: toTick - fromTick, trackIds: [...trackIds], moveLocations: wholeSong(arrangement, trackIds) }] };
}

export function insertTime(arrangement: Arrangement, atTick: number, durationTick: number, trackIds = songTracks(arrangement)): OpResult {
    if (!(durationTick > 0)) return { verbs: [] };
    return { verbs: [{ kind: 'insertTime', atTick, durationTick, trackIds: [...trackIds], moveLocations: wholeSong(arrangement, trackIds) }] };
}

/** A stretch of the song goes to `atTick`, or with `copy` is put in there once more. */
export function moveTime(arrangement: Arrangement, fromTick: number, toTick: number, atTick: number, copy = false, trackIds = songTracks(arrangement)): OpResult {
    if (!(toTick > fromTick)) return { verbs: [] };
    if (!copy && atTick > fromTick && atTick < toTick) return { verbs: [], rejected: 'a stretch of the song cannot go inside itself' };
    if (!copy && (atTick === fromTick || atTick === toTick)) return { verbs: [] };
    return { verbs: [{ kind: 'moveTime', fromTick, toTick, atTick, ...(copy && { copy }), trackIds: [...trackIds], moveLocations: wholeSong(arrangement, trackIds) }] };
}

function automaticVelocity(notes: readonly ArrangementNote[], tick: number): number {
    if (!notes.length) return 64;
    const ordered = [...notes].sort((a, b) => a.tick - b.tick);
    const after = ordered.find((note) => note.tick >= tick);
    const before = [...ordered].reverse().find((note) => note.tick <= tick);
    if (!before) return after?.vel ?? 64;
    if (!after) return before.vel ?? 64;
    if (after.tick === before.tick) return before.vel ?? after.vel ?? 64;
    const mix = (tick - before.tick) / (after.tick - before.tick);
    return Math.round((before.vel ?? 64) + ((after.vel ?? 64) - (before.vel ?? 64)) * mix);
}

/** What is left of a note where another is put on its key: what comes before that one, else what comes after it, else nothing. */
function giveWay(note: ArrangementNote, to: ArrangementNote): { tick?: number; durTick: number } | null {
    if (note.tick < to.tick) return { durTick: to.tick - note.tick };
    const left = note.tick + note.durTick - (to.tick + to.durTick);
    return left > 0 ? { tick: to.tick + to.durTick, durTick: left } : null;
}

/**
 * A key sounds once at a time. A note that is moved, copied or made longer onto
 * a key another note holds takes the place there, as a drawn one does. Worked
 * out from the song as it was, so what a drag only passes over is whole again.
 */
function takePlace(arrangement: Arrangement, verbs: Verb[]): Verb[] {
    const editIds: string[] = [];
    for (let i = 0; i < verbs.length; i++) {
        const verb = verbs[i]!;
        if (verb.kind === 'editNote') editIds.push(verb.noteId);
    }
    if (editIds.length > 0) findNotes(arrangement, editIds);

    const placed = new Map<string, { note: ArrangementNote; was?: ArrangementNote }[]>();
    const place = (sourceId: string, note: ArrangementNote, was?: ArrangementNote) => {
        let list = placed.get(sourceId);
        if (!list) placed.set(sourceId, (list = []));
        list.push({ note, was });
    };
    const gone: string[] = [];
    for (let i = 0; i < verbs.length; i++) {
        const verb = verbs[i]!;
        if (verb.kind === 'addNote') place(verb.sourceId, verb.note);
        else if (verb.kind === 'removeNote') gone.push(verb.noteId);
        else if (verb.kind === 'editNote') {
            const { sourceId, note: was } = findNote(arrangement, verb.noteId)!;
            const note = { ...was, ...verb.patch } as ArrangementNote;
            if (note.tick !== was.tick || note.durTick !== was.durTick || note.pitch !== was.pitch) place(sourceId, note, was);
        }
    }
    const room: Verb[] = [];
    for (const [sourceId, notes] of placed) {
        const source = arrangement.sources![sourceId]!;
        if (source.kind !== 'midi') continue;
        const moved = new Set<string | undefined>(gone);
        const onKey = new Map<number, typeof notes>();
        for (let i = 0; i < notes.length; i++) {
            const item = notes[i]!;
            moved.add(item.note.id);
            let list = onKey.get(item.note.pitch);
            if (!list) onKey.set(item.note.pitch, (list = []));
            list.push(item);
        }
        for (let i = 0; i < source.notes.length; i++) {
            const still = source.notes[i]!;
            if (moved.has(still.id)) continue;
            const keyItems = onKey.get(still.pitch);
            if (!keyItems) continue;
            let left: ArrangementNote | null = still;
            for (let j = 0; j < keyItems.length; j++) {
                const { note } = keyItems[j]!;
                if (!left || !overlaps(left, note)) continue;
                const rest = giveWay(left, note);
                left = rest && { ...left, ...rest };
            }
            if (!left) room.push({ kind: 'removeNote', noteId: still.id! });
            else if (left !== still) room.push({ kind: 'editNote', noteId: still.id!, patch: { tick: left.tick, durTick: left.durTick } });
        }
        // Two that were apart and now meet, as when they are put on the grid: the first ends where the second begins.
        for (const items of onKey.values()) {
            items.sort((a, b) => a.note.tick - b.note.tick);
            for (let index = 0; index < items.length - 1; index++) {
                const item = items[index]!;
                const next = items[index + 1]!;
                if (!next.was || !item.was || item.note.tick === next.note.tick || !overlaps(item.note, next.note) || (item.was.pitch === next.was.pitch && overlaps(item.was, next.was))) continue;
                room.push({ kind: 'editNote', noteId: item.note.id!, patch: { durTick: next.note.tick - item.note.tick } });
            }
        }
    }
    return room.length ? [...verbs, ...room] : verbs;
}

/** BC-30/34. Draw is one atomic batch, including overlap side effects. */
export function drawNotes(
    arrangement: Arrangement,
    clipId: string,
    inputs: readonly NoteInput[],
    mintId: (prefix: string) => string,
    overlapPolicy: NoteOverlapPolicy = 'truncate-existing',
): OpResult {
    const target = sourceForClip(arrangement, clipId);
    if (!target) return { verbs: [], rejected: `clip "${clipId}" is not a MIDI clip` };
    const invalid = inputs.map(validNote).find(Boolean);
    if (invalid) return { verbs: [], rejected: invalid };

    const working = target.source.notes.map((note) => ({ ...note }));
    const verbs: Verb[] = [];
    const selectedNoteIds: string[] = [];
    for (const value of inputs) {
        if (working.some((note) => note.tick === value.tick && note.pitch === value.pitch)) continue;
        let addition: ArrangementNote = { ...value, id: value.id ?? mintId('note'), vel: value.vel ?? automaticVelocity(working, value.tick) };
        let conflicts = working.filter((note) => note.pitch === addition.pitch && overlaps(note, addition));
        if (overlapPolicy === 'reject' && conflicts.length) return { verbs: [], rejected: 'note overlaps an existing note' };
        if (overlapPolicy === 'truncate-addition') {
            for (const note of conflicts.sort((a, b) => a.tick - b.tick)) {
                const end = addition.tick + addition.durTick;
                const noteEnd = note.tick + note.durTick;
                if (note.tick <= addition.tick) addition = { ...addition, tick: noteEnd, durTick: end - noteEnd };
                else addition = { ...addition, durTick: note.tick - addition.tick };
                if (addition.durTick < 1) break;
            }
            if (addition.durTick < 1) continue;
            conflicts = working.filter((note) => note.pitch === addition.pitch && overlaps(note, addition));
        }
        if (overlapPolicy === 'extend' && conflicts.length) {
            const keeper = conflicts[0]!;
            const start = Math.min(keeper.tick, addition.tick);
            const end = Math.max(addition.tick + addition.durTick, ...conflicts.map((note) => note.tick + note.durTick));
            const patch = { tick: start, durTick: end - start };
            verbs.push({ kind: 'editNote', noteId: keeper.id!, patch });
            Object.assign(keeper, patch);
            for (const conflict of conflicts.slice(1)) {
                verbs.push({ kind: 'removeNote', noteId: conflict.id! });
                working.splice(working.indexOf(conflict), 1);
            }
            selectedNoteIds.push(keeper.id!);
            continue;
        }
        if (overlapPolicy === 'replace') {
            for (const conflict of conflicts) {
                verbs.push({ kind: 'removeNote', noteId: conflict.id! });
                working.splice(working.indexOf(conflict), 1);
            }
        } else if (overlapPolicy === 'truncate-existing') {
            for (const conflict of conflicts) {
                const patch = giveWay(conflict, addition);
                if (patch) {
                    verbs.push({ kind: 'editNote', noteId: conflict.id!, patch });
                    Object.assign(conflict, patch);
                } else {
                    verbs.push({ kind: 'removeNote', noteId: conflict.id! });
                    working.splice(working.indexOf(conflict), 1);
                }
            }
        }
        const index = working.length;
        verbs.push({ kind: 'addNote', sourceId: target.source.id, index, note: addition });
        working.push(addition);
        selectedNoteIds.push(addition.id!);
    }
    return { verbs, selectedNoteIds };
}

const EMPTY_CLIPS: ArrangementClip[] = [];

function clipsForSource(arrangement: Arrangement, sourceId: string): ArrangementClip[] {
    return trackLookup(arrangement.tracks).clipsBySource.get(sourceId) ?? EMPTY_CLIPS;
}

/** Where a note of a source goes when it is moved to `tick`. In a loop what leaves at one end comes in at the other, as it is heard there. */
function placeInLoop(arrangement: Arrangement, sourceId: string): ((tick: number) => number) | undefined {
    const loop = clipsForSource(arrangement, sourceId).find((clip) => clip.round);
    if (!loop) return undefined;
    const start = loop.sourceStart ?? 0;
    return (tick) => start + wrap(tick - start, loop.round!);
}

/**
 * An edit of notes, and room for it: a note that was heard and now reaches
 * behind its clip's end takes that end along, to the end of its bar. Notes
 * that are added do so in the clip `into`. What was cut off before stays cut
 * off, whatever else happens to it.
 */
export function withRoom(arrangement: Arrangement, verbs: Verb[], into?: string): Verb[] {
    const editIds: string[] = [];
    for (let i = 0; i < verbs.length; i++) {
        const verb = verbs[i]!;
        if (verb.kind === 'editNote' && (verb.patch.tick !== undefined || verb.patch.durTick !== undefined)) editIds.push(verb.noteId);
    }
    if (editIds.length > 0) findNotes(arrangement, editIds);

    const grown = new Map<string, number>();
    const reach = (clip: ArrangementClip, note: Pick<ArrangementNote, 'tick' | 'durTick'>) => {
        const end = clip.startTick - (clip.sourceStart ?? 0) + note.tick + note.durTick;
        if (end > clip.startTick + clip.lengthTick) grown.set(clip.id!, Math.max(grown.get(clip.id!) ?? 0, end));
    };
    const intoClip = into ? findClip(arrangement, into)?.clip : undefined;
    for (let i = 0; i < verbs.length; i++) {
        const verb = verbs[i]!;
        if (verb.kind === 'addNote' && intoClip) {
            if (intoClip.sourceId === verb.sourceId) reach(intoClip, verb.note);
        } else if (verb.kind === 'editNote' && (verb.patch.tick !== undefined || verb.patch.durTick !== undefined)) {
            const found = findNote(arrangement, verb.noteId);
            if (!found) continue;
            const { note, sourceId } = found;
            const clips = clipsForSource(arrangement, sourceId);
            for (let ci = 0; ci < clips.length; ci++) {
                const clip = clips[ci]!;
                const from = clip.sourceStart ?? 0;
                if (note.tick + note.durTick > from && note.tick + note.durTick <= from + clip.lengthTick) reach(clip, { ...note, ...verb.patch });
            }
        }
    }
    if (grown.size === 0) return verbs;
    const tb = timebase(arrangement);
    const prefix: Verb[] = [];
    for (const [clipId, end] of grown) {
        const { clip } = findClip(arrangement, clipId)!;
        const to = Math.min(roomOf(arrangement, clip), barEnd(tb, end));
        if (to > clip.startTick + clip.lengthTick) prefix.push(...trimClip(arrangement, [clipId], 'end', to).verbs);
    }
    return prefix.length ? [...prefix, ...verbs] : verbs;
}

/** How far notes go up or down: all by as much, or each to where a rule puts it (a step of the key). */
type PitchMove = number | ((pitch: number) => number);

/** The move for each of these notes. By a number they keep their distances, so none leaves what a note can be. */
function pitchMove(found: readonly LocatedNote[], by: PitchMove): (pitch: number) => number {
    if (typeof by === 'function') return by;
    let minPitch = Infinity;
    let maxPitch = -Infinity;
    for (let i = 0; i < found.length; i++) {
        const p = found[i]!.note.pitch;
        if (p < minPitch) minPitch = p;
        if (p > maxPitch) maxPitch = p;
    }
    const delta = Math.max(-minPitch, Math.min(by, 127 - maxPitch));
    return (pitch) => pitch + delta;
}

/** Each of these notes on a pitch of its own. */
export function placeNotes(arrangement: Arrangement, pitches: ReadonlyMap<string, number>): OpResult {
    const ids = [...pitches.keys()];
    const found = findNotes(arrangement, ids);
    const verbs: Verb[] = found.map(({ note }) => ({ kind: 'editNote', noteId: note.id!, patch: { pitch: pitches.get(note.id!)! } }));
    return { verbs: takePlace(arrangement, verbs) };
}

/** BC-31. A shared clamped delta preserves the selection's relative geometry. */
export function moveNotes(arrangement: Arrangement, noteIds: readonly string[], deltaTick = 0, deltaPitch: PitchMove = 0): OpResult {
    const found = findNotes(arrangement, noteIds);
    if (!found.length) return { verbs: [], skipped: [...noteIds] };
    const places = new Map<string, ((tick: number) => number) | undefined>();
    const minStarts = new Map<string, number>();
    let tickDelta = deltaTick;
    for (let i = 0; i < found.length; i++) {
        const { sourceId, note } = found[i]!;
        let start = minStarts.get(sourceId);
        if (start === undefined) {
            const loop = placeInLoop(arrangement, sourceId);
            places.set(sourceId, loop);
            if (loop) {
                start = Number.NEGATIVE_INFINITY;
            } else {
                const clips = clipsForSource(arrangement, sourceId);
                if (clips.length === 0) start = 0;
                else {
                    start = Infinity;
                    for (let ci = 0; ci < clips.length; ci++) {
                        const s = clips[ci]!.sourceStart ?? 0;
                        if (s < start) start = s;
                    }
                }
            }
            minStarts.set(sourceId, start);
        }
        const floor = start - note.tick;
        if (floor > tickDelta) tickDelta = floor;
    }
    const pitchOf = pitchMove(found, deltaPitch);
    const foundIds = new Set<string>();
    const verbs: Verb[] = new Array(found.length);
    for (let i = 0; i < found.length; i++) {
        const { sourceId, note } = found[i]!;
        foundIds.add(note.id!);
        const tick = note.tick + tickDelta;
        const loop = places.get(sourceId);
        verbs[i] = { kind: 'editNote', noteId: note.id!, patch: { tick: loop ? loop(tick) : tick, pitch: pitchOf(note.pitch) } };
    }
    const placed = takePlace(arrangement, withRoom(arrangement, verbs));
    const bends = bendsAlong(arrangement, noteIds, placed, { by: tickDelta }, places.keys());
    return {
        verbs: bends.length ? [...placed, ...bends] : placed,
        skipped: foundIds.size === noteIds.length ? [] : noteIds.filter((id) => !foundIds.has(id)),
    };
}

export function copyNotes(
    arrangement: Arrangement,
    noteIds: readonly string[],
    deltaTick: number,
    deltaPitch: PitchMove,
    mintId: (prefix: string) => string,
): OpResult {
    const found = findNotes(arrangement, noteIds);
    if (!found.length) return { verbs: [], skipped: [...noteIds] };
    const places = new Map<string, ((tick: number) => number) | undefined>();
    let tickDelta = deltaTick;
    for (let i = 0; i < found.length; i++) {
        const { sourceId, note } = found[i]!;
        if (!places.has(sourceId)) places.set(sourceId, placeInLoop(arrangement, sourceId));
        if (!places.get(sourceId) && -note.tick > tickDelta) tickDelta = -note.tick;
    }
    const pitchOf = pitchMove(found, deltaPitch);
    const selectedNoteIds: string[] = [];
    const perSourceCount = new Map<string, number>();
    const foundIds = new Set<string>();
    const verbs = found.map(({ sourceId, source, note }): Verb => {
        foundIds.add(note.id!);
        const tick = note.tick + tickDelta;
        const copy = { ...note, id: mintId('note'), tick: places.get(sourceId)?.(tick) ?? tick, pitch: pitchOf(note.pitch) };
        selectedNoteIds.push(copy.id!);
        const index = source.notes.length + (perSourceCount.get(sourceId) ?? 0);
        perSourceCount.set(sourceId, (perSourceCount.get(sourceId) ?? 0) + 1);
        return { kind: 'addNote', sourceId, index, note: copy };
    });
    const placed = takePlace(arrangement, verbs);
    const bends = bendsAlong(arrangement, noteIds, placed, { by: tickDelta, copy: true }, places.keys());
    return {
        verbs: bends.length ? [...placed, ...bends] : placed,
        selectedNoteIds,
        skipped: foundIds.size === noteIds.length ? [] : noteIds.filter((id) => !foundIds.has(id)),
    };
}

export type HeldNote = ArrangementNote & { id: string };

/** Notes that are struck together, the earliest first and the lowest first in each. Played by hand they are a little apart; strummed, they still end together. */
export function struckTogether(notes: readonly HeldNote[], ppq: number): HeldNote[][] {
    const near = ppq / 16;
    const chords: HeldNote[][] = [];
    let last = Number.NEGATIVE_INFINITY;
    for (const note of [...notes].sort((a, b) => a.tick - b.tick)) {
        const end = note.tick + note.durTick;
        if (note.tick - last <= near || chords.at(-1)?.some((other) => Math.abs(other.tick + other.durTick - end) <= near)) chords.at(-1)!.push(note);
        else chords.push([note]);
        last = note.tick;
    }
    return chords.map((chord) => chord.sort((a, b) => a.pitch - b.pitch));
}

/** Notes of one source, looked up and held to what is there. */
function held(arrangement: Arrangement, noteIds: readonly string[]): { sourceId: string; notes: HeldNote[] } | null {
    const found = findNotes(arrangement, noteIds);
    const sourceId = found[0]?.sourceId;
    return sourceId === undefined ? null : { sourceId, notes: found.filter((item) => item.sourceId === sourceId).map(({ note }) => note as HeldNote) };
}

/** Notes drawn apart or pushed together in time, from where the first of them begins: twice as long is half as fast. */
export function stretchNotes(arrangement: Arrangement, noteIds: readonly string[], ratio: number): OpResult {
    const hand = held(arrangement, noteIds);
    if (!hand || !(ratio > 0)) return { verbs: [] };
    const from = Math.min(...hand.notes.map((note) => note.tick));
    const at = (tick: number) => Math.round(from + (tick - from) * ratio);
    const placed = hand.notes.map((note) => ({ id: note.id, tick: at(note.tick), durTick: Math.max(1, at(note.tick + note.durTick) - at(note.tick)) }));
    const verbs = placed.map(({ id, tick, durTick }): Verb => ({ kind: 'editNote', noteId: id, patch: { tick, durTick } }));
    return { verbs: takePlace(arrangement, withRoom(arrangement, verbs)) };
}

/** How far the notes of a chord are apart, from the first to the last: above 0 the lowest comes first, below 0 the highest. */
export const spreadOf = (chord: readonly HeldNote[]): number => (chord.length < 2 ? 0 : chord.at(-1)!.tick - chord[0]!.tick);

/** Chords strummed: their notes come one after the other over `spread` ticks, and end when they did. */
export function strumNotes(arrangement: Arrangement, noteIds: readonly string[], spread: number): OpResult {
    const hand = held(arrangement, noteIds);
    if (!hand) return { verbs: [] };
    const ppq = arrangement.ppq ?? 960;
    const verbs = struckTogether(hand.notes, ppq).filter((chord) => chord.length > 1).flatMap((chord) => {
        const from = Math.min(...chord.map((note) => note.tick));
        return chord.map((note, index): Verb => {
            const along = index / (chord.length - 1);
            const end = note.tick + note.durTick;
            const tick = Math.min(end - 1, Math.round(from + Math.abs(spread) * (spread < 0 ? 1 - along : along)));
            return { kind: 'editNote', noteId: note.id, patch: { tick, durTick: end - tick } };
        });
    });
    return { verbs: takePlace(arrangement, verbs) };
}

/** Notes cut into pieces of `cell`, each from its own start. What is no longer than one stays whole. */
export function chopNotes(arrangement: Arrangement, noteIds: readonly string[], cell: number, mintId: (prefix: string) => string): OpResult {
    const hand = held(arrangement, noteIds);
    const piece = Math.max(1, Math.round(cell));
    if (!hand) return { verbs: [] };
    let index = 0;
    const base = arrangement.sources![hand.sourceId] as MidiSource;
    const selectedNoteIds: string[] = [];
    const verbs = hand.notes.flatMap((note): Verb[] => {
        selectedNoteIds.push(note.id);
        if (note.durTick <= piece) return [];
        const pieces: Verb[] = [{ kind: 'editNote', noteId: note.id, patch: { durTick: piece } }];
        for (let at = piece; at < note.durTick; at += piece) {
            const id = mintId('note');
            selectedNoteIds.push(id);
            pieces.push({ kind: 'addNote', sourceId: hand.sourceId, index: base.notes.length + index++, note: { ...note, id, tick: note.tick + at, durTick: Math.min(piece, note.durTick - at) } });
        }
        return pieces;
    });
    return { verbs, selectedNoteIds };
}

/**
 * Notes joined: those on one key become one, from the first to the end of the
 * last. Where each is on a key of its own, each is held until the next begins.
 */
export function joinNotes(arrangement: Arrangement, noteIds: readonly string[]): OpResult {
    const hand = held(arrangement, noteIds);
    if (!hand || hand.notes.length < 2) return { verbs: [] };
    const onKey = new Map<number, HeldNote[]>();
    for (const note of [...hand.notes].sort((a, b) => a.tick - b.tick)) {
        let list = onKey.get(note.pitch);
        if (!list) onKey.set(note.pitch, (list = []));
        list.push(note);
    }
    // One key, or one chord, struck again and again. A tune that comes back to a note is a tune.
    const chords = struckTogether(hand.notes, arrangement.ppq ?? 960);
    const alike = chords.every((chord) => chord.map((note) => note.pitch).join() === chords[0]!.map((note) => note.pitch).join());
    if (alike && chords.length > 1) {
        const rows = [...onKey.values()];
        return {
            verbs: takePlace(arrangement, rows.flatMap(([first, ...rest]): Verb[] => [
                ...rest.map((note): Verb => ({ kind: 'removeNote', noteId: note.id })),
                { kind: 'editNote', noteId: first!.id, patch: { durTick: Math.max(...[first!, ...rest].map((note) => note.tick + note.durTick)) - first!.tick } },
            ])),
            selectedNoteIds: rows.map(([first]) => first!.id),
        };
    }
    const verbs = chords.slice(0, -1).flatMap((chord, index) => {
        const next = Math.min(...chords[index + 1]!.map((note) => note.tick));
        return chord.flatMap((note): Verb[] => (next - note.tick === note.durTick ? [] : [{ kind: 'editNote', noteId: note.id, patch: { durTick: Math.max(1, next - note.tick) } }]));
    });
    return { verbs: takePlace(arrangement, verbs), selectedNoteIds: hand.notes.map((note) => note.id) };
}

/** BC-32. Hit-zone choice is UI geometry; this function implements its atomic resize. */
export function resizeNotes(
    arrangement: Arrangement,
    noteIds: readonly string[],
    edge: 'start' | 'end',
    value: { deltaTick?: number; at?: number; mode?: 'relative' | 'absolute' },
): OpResult {
    const found = findNotes(arrangement, noteIds);
    if (!found.length) return { verbs: [], skipped: [...noteIds] };
    const mode = value.mode ?? 'relative';
    const primaryEdge = edge === 'start' ? found[0]!.note.tick : found[0]!.note.tick + found[0]!.note.durTick;
    const delta = value.deltaTick ?? ((value.at ?? primaryEdge) - primaryEdge);
    const roomBySource = new Map<string, number>();
    const verbs: Verb[] = [];
    for (const { note, source } of found) {
        const oldEnd = note.tick + note.durTick;
        const requested = mode === 'absolute' ? (value.at ?? primaryEdge + delta) : (edge === 'start' ? note.tick : oldEnd) + delta;
        if (edge === 'start') {
            const tick = Math.max(0, Math.min(oldEnd - 1, requested));
            verbs.push({ kind: 'editNote', noteId: note.id!, patch: { tick, durTick: oldEnd - tick } });
        } else {
            // In a loop to the end of its round, else as far as its clip can grow.
            let room = roomBySource.get(source.id);
            if (room === undefined) {
                room = source.lengthTick;
                const clips = clipsForSource(arrangement, source.id);
                for (let ci = 0; ci < clips.length; ci++) {
                    const clip = clips[ci]!;
                    const reach = (clip.sourceStart ?? 0) + (clip.round ?? roomOf(arrangement, clip) - clip.startTick);
                    if (reach > room) room = reach;
                }
                roomBySource.set(source.id, room);
            }
            const end = Math.max(note.tick + 1, Math.min(room, requested));
            verbs.push({ kind: 'editNote', noteId: note.id!, patch: { durTick: end - note.tick } });
        }
    }
    return { verbs: takePlace(arrangement, withRoom(arrangement, verbs)) };
}

/*
 * `noteResizeZone` lived here — a second implementation of BC-32's hit zone that
 * nothing in production ever called, and that after HA-18 CONTRADICTED the one
 * the roll actually uses (`>10` exclusive against `<10` inclusive) while holding
 * the contract test that was supposed to pin it. Code values #7 and #8: the
 * shipped path is `resizeEdge` in `components/PianoRoll/geometry.ts`, and it is
 * now the only one. `pianoRollContracts.test.ts` gates that one.
 */

export function eraseNotes(arrangement: Arrangement, request: { noteIds?: readonly string[]; range?: NoteRange }): OpResult {
    const ids = request.noteIds ? [...request.noteIds] : Object.entries(arrangement.sources ?? {}).flatMap(([sourceId, source]) => {
        if (source.kind !== 'midi' || request.range?.sourceId && request.range.sourceId !== sourceId) return [];
        const range = request.range;
        if (!range) return [];
        return source.notes.filter((note) => note.tick < range.toTick && note.tick + note.durTick > range.fromTick && note.pitch >= (range.minPitch ?? 0) && note.pitch <= (range.maxPitch ?? 127)).map((note) => note.id!);
    });
    const found = findNotes(arrangement, ids);
    const existingIds = new Set<string>();
    const sourceIds = new Set<string>();
    const existing: string[] = [];
    for (let i = 0; i < found.length; i++) {
        const item = found[i]!;
        const id = item.note.id!;
        existing.push(id);
        existingIds.add(id);
        sourceIds.add(item.sourceId);
    }
    const verbs = existing.map((noteId): Verb => ({ kind: 'removeNote', noteId }));
    const bends = bendsAlong(arrangement, existing, verbs, 'away', sourceIds);
    return {
        verbs: bends.length ? [...verbs, ...bends] : verbs,
        skipped: existingIds.size === ids.length ? [] : ids.filter((id) => !existingIds.has(id)),
    };
}

/**
 * The KNIFE, on a note (U11).
 *
 * The Song's knife is `splitAt`; this is its twin one level down, and it is
 * built from the two note verbs that already exist rather than a new one: the
 * left half is an `editNote` that shortens the original (so its id, and every
 * selection pointing at it, survives the cut) and the right half is one
 * `addNote`. `apply()` batches both, so one cut is one Ctrl+Z.
 *
 * `atTick` is a SOURCE tick — the same coordinate `note.tick` is in.
 *
 * NO SLIVERS. A cut is refused unless BOTH halves clear `minLengthTick`, which
 * defaults to the floor the Draw tool already uses (`noteDragFloor`). Testing
 * only for `tick < at < end` was true at the exact edge and false one tick in:
 * with `Ctrl` suspending the snap, a press 1px inside a note's left edge minted
 * a 99-tick fragment that renders about a pixel wide, cannot be grabbed and is
 * under the drag floor — a gesture producing something the player cannot then
 * undo by hand. A caller with a grid passes it, so "one snap unit" is the floor
 * where snapping is on and 1/32 where it is not.
 */
export function splitNotes(
    arrangement: Arrangement,
    noteIds: readonly string[],
    atTick: number,
    mintId: (prefix: string) => string,
    minLengthTick?: number,
): OpResult {
    const at = Math.round(atTick);
    const floor = Math.max(1, Math.round(minLengthTick ?? noteDragFloor(arrangement.ppq ?? 960)));
    const verbs: Verb[] = [];
    const selectedNoteIds: string[] = [];
    const skipped: string[] = [];
    /* N5: one running index per source, so a multi-note cut appends in order. */
    const appended = new Map<string, number>();
    findNotes(arrangement, noteIds);
    for (const id of noteIds) {
        const found = findNote(arrangement, id);
        if (!found) { skipped.push(id); continue; }
        const noteEnd = found.note.tick + found.note.durTick;
        if (at - found.note.tick < floor || noteEnd - at < floor) { skipped.push(id); continue; }
        const { note, source, sourceId } = found;
        const end = note.tick + note.durTick;
        const right: ArrangementNote = { ...note, id: mintId('note'), tick: at, durTick: end - at };
        verbs.push({ kind: 'editNote', noteId: note.id!, patch: { durTick: at - note.tick } });
        const index = source.notes.length + (appended.get(sourceId) ?? 0);
        appended.set(sourceId, (appended.get(sourceId) ?? 0) + 1);
        verbs.push({ kind: 'addNote', sourceId, index, note: right });
        selectedNoteIds.push(right.id!);
    }
    return { verbs, selectedNoteIds, skipped };
}

/** BC-33. Without smush, one out-of-range value rejects the entire stroke. */
export function setVelocity(
    arrangement: Arrangement,
    noteIds: readonly string[],
    request: { mode: 'delta' | 'set' | 'ramp'; amount?: number; from?: number; to?: number; smush?: boolean },
): OpResult {
    const found = findNotes(arrangement, noteIds);
    const ordered = [...found].sort((a, b) => a.note.tick - b.note.tick || a.index - b.index);
    const values = new Map<string, number>();
    ordered.forEach(({ note }, index) => {
        let value: number;
        if (request.mode === 'delta') value = (note.vel ?? 64) + (request.amount ?? 0);
        else if (request.mode === 'set') value = request.amount ?? note.vel ?? 64;
        else {
            const mix = ordered.length <= 1 ? 0 : index / (ordered.length - 1);
            value = Math.round((request.from ?? 64) + ((request.to ?? request.from ?? 64) - (request.from ?? 64)) * mix);
        }
        values.set(note.id!, value);
    });
    if (!request.smush && [...values.values()].some((value) => value < 0 || value > 127)) return { verbs: [], rejected: 'velocity step would leave the 0–127 range' };
    return { verbs: found.map(({ note }) => ({ kind: 'editNote', noteId: note.id!, patch: { vel: Math.max(0, Math.min(127, values.get(note.id!)!)) } })) };
}

/** BC-35. Transposition follows the same whole-selection rejection law as velocity. */
export function transposeNotes(arrangement: Arrangement, noteIds: readonly string[], semitones: number): OpResult {
    const found = findNotes(arrangement, noteIds);
    if (found.some(({ note }) => note.pitch + semitones < 0 || note.pitch + semitones > 127)) return { verbs: [], rejected: 'transpose would leave the 0–127 pitch range' };
    return { verbs: takePlace(arrangement, found.map(({ note }) => ({ kind: 'editNote', noteId: note.id!, patch: { pitch: note.pitch + semitones } }))) };
}

function quantizeCandidate(tick: number, grid: number, offset: number, swing: number): number {
    const position = tick - offset;
    const index = Math.round(position / grid);
    if (swing === 0) return index * grid + offset;
    const displacement = grid * swing / 300;
    const swung = (point: number) => point * grid + (Math.abs(point) % 2 === 1 ? displacement : 0) + offset;
    const current = swung(index);
    const previous = swung(index - 1);
    return Math.abs(tick - previous) < Math.abs(tick - current) ? previous : current;
}

/** Every second step late, by how much of two steps the first takes. `position` is where the notes' own ticks begin in the song, whose beats these are. */
export function swingNotes(arrangement: Arrangement, noteIds: readonly string[], { step, share, position }: { step: number; share: number; position: number }): OpResult {
    const at = (tick: number) => swung(tick + position, step, share) - position;
    const found = findNotes(arrangement, noteIds);
    return { verbs: takePlace(arrangement, found.flatMap(({ note }): Verb[] => {
        const [tick, durTick] = [at(note.tick), at(note.tick + note.durTick) - at(note.tick)];
        return tick === note.tick && durTick === note.durTick ? [] : [{ kind: 'editNote', noteId: note.id!, patch: { tick, durTick: Math.max(1, durTick) } }];
    })) };
}

/** Notes as a hand plays them (`loosened`). `position` is where the notes' own ticks begin in the song, `from` where they are first heard there. */
export function loosenNotes(arrangement: Arrangement, noteIds: readonly string[], { position, from, ticks, hard }: { position: number; from: number; ticks: number; hard: number }): OpResult {
    const found = findNotes(arrangement, noteIds);
    const played = loosened(found.map(({ note }) => ({ id: note.id!, at: note.tick + position, durTick: note.durTick, pitch: note.pitch, vel: note.vel })), { ticks, hard, from });
    return { verbs: takePlace(arrangement, played.map(({ id, at, durTick, vel }): Verb => ({ kind: 'editNote', noteId: id, patch: { tick: Math.max(0, at - position), durTick, vel } }))) };
}

/** BC-37, re-derived from Ardour: length uses fully quantized edges, never strength. */
export function quantizeNotes(
    arrangement: Arrangement,
    noteIds: readonly string[],
    request: { startGrid: number; endGrid?: number; snapStart?: boolean; snapEnd?: boolean; strength?: number; swing?: number; threshold?: number; position?: number },
): OpResult {
    const snapStart = request.snapStart ?? true;
    const snapEnd = request.snapEnd ?? false;
    if (!snapStart && !snapEnd) return { verbs: [] };
    if (!(request.startGrid > 0) || !((request.endGrid ?? request.startGrid) > 0)) return { verbs: [], rejected: 'quantize grids must be greater than zero' };
    const endGrid = request.endGrid ?? request.startGrid;
    const strength = (request.strength ?? 100) / 100;
    const swing = request.swing ?? 0;
    const threshold = request.threshold ?? 0;
    const position = request.position ?? 0;
    // Swing is about pairs, counted in the song: a clip that begins on the second of one keeps it the late one.
    const whole = request.startGrid * (swing ? 2 : 1);
    const roundPos = Math.round(position / whole) * whole;
    const offset = roundPos - position;
    const found = findNotes(arrangement, noteIds);
    const verbs: Verb[] = [];
    for (let i = 0; i < found.length; i++) {
        const note = found[i]!.note;
        const candidateStart = quantizeCandidate(note.tick, request.startGrid, offset, swing);
        const startDelta = candidateStart - note.tick;
        const movedStart = snapStart && Math.abs(startDelta) >= threshold ? note.tick + Math.round(startDelta * strength) : note.tick;
        const patch: { tick?: number; durTick?: number } = {};
        if (snapStart && movedStart !== note.tick) patch.tick = movedStart;
        if (snapEnd) {
            const oldEnd = note.tick + note.durTick;
            const candidateEnd = quantizeCandidate(oldEnd, endGrid, offset, swing);
            const endDelta = candidateEnd - oldEnd;
            if (Math.abs(endDelta) >= threshold) {
                let duration = candidateEnd - candidateStart;
                if (duration === 0) duration = endGrid;
                patch.durTick = duration;
            }
        }
        if (Object.keys(patch).length) verbs.push({ kind: 'editNote', noteId: note.id!, patch });
    }
    return { verbs: takePlace(arrangement, verbs) };
}

function locateAutomationLane(arrangement: Arrangement, laneId: string) {
    return trackLookup(arrangement.tracks).laneById.get(laneId);
}

export function setAutomationPoints(arrangement: Arrangement, laneId: string, points: AutomationPoint[]): OpResult {
    const found = locateAutomationLane(arrangement, laneId);
    if (!found) return { verbs: [], rejected: `no automation lane "${laneId}"` };
    return { verbs: points.map((point) => ({ kind: 'setAutomationPoint', laneId, point })) };
}

/** BC-39: move points as one batch, stopping one tick before an unselected neighbour. */
export function moveAutomationPoints(
    arrangement: Arrangement,
    laneId: string,
    ticks: readonly number[],
    deltaTick = 0,
    deltaValue = 0,
    push = false,
): OpResult {
    const found = locateAutomationLane(arrangement, laneId);
    if (!found) return { verbs: [], rejected: `no automation lane "${laneId}"` };
    const selectedTicks = new Set(ticks);
    const grabbed = found.lane.points.filter((point) => selectedTicks.has(point.tick));
    if (!grabbed.length) return { verbs: [], skipped: [...ticks].map(String) };
    const moving = push
        ? found.lane.points.filter((point) => point.tick >= Math.min(...grabbed.map((item) => item.tick)))
        : grabbed;
    const movingTicks = new Set(moving.map((point) => point.tick));
    const stationary = found.lane.points.filter((point) => !movingTicks.has(point.tick));
    let safeDelta = Math.round(deltaTick);
    safeDelta = Math.max(safeDelta, -Math.min(...moving.map((point) => point.tick)));
    for (const point of moving) {
        const left = stationary.filter((item) => item.tick < point.tick).at(-1);
        const right = stationary.find((item) => item.tick > point.tick);
        if (left) safeDelta = Math.max(safeDelta, left.tick + 1 - point.tick);
        if (right) safeDelta = Math.min(safeDelta, right.tick - 1 - point.tick);
    }
    const descriptor = descriptorForLane(arrangement, found.lane);
    const moved = moving.map((point) => ({
        tick: point.tick + safeDelta,
        value: descriptor
            ? Math.max(descriptor.min, Math.min(descriptor.max, point.value + deltaValue))
            : point.value + deltaValue,
    }));
    const fromTick = Math.min(...moving.map((point) => point.tick), ...moved.map((point) => point.tick));
    const toTick = Math.max(...moving.map((point) => point.tick), ...moved.map((point) => point.tick));
    const untouchedWithin = found.lane.points.filter((point) => point.tick >= fromTick && point.tick <= toTick && !movingTicks.has(point.tick));
    return { verbs: [{ kind: 'setAutomationRange', laneId, fromTick, toTick, points: [...untouchedWithin, ...moved] }] };
}

/** BC-40 local range replacement with one-tick boundary guards and commit thinning. */
export function setAutomationRange(
    arrangement: Arrangement,
    laneId: string,
    fromTick: number,
    toTick: number,
    points: AutomationPoint[],
    factor = 20,
): OpResult {
    const found = locateAutomationLane(arrangement, laneId);
    if (!found) return { verbs: [], rejected: `no automation lane "${laneId}"` };
    if (!(toTick >= fromTick) || fromTick < 0) return { verbs: [], rejected: 'automation range is invalid' };
    const descriptor = descriptorForLane(arrangement, found.lane);
    const authored = descriptor?.toggled ? [...points] : thinAutomationPoints(points, factor);
    const guarded = [...authored];
    const leftTick = Math.round(fromTick) - 1;
    const rightTick = Math.round(toTick) + 1;
    if (leftTick >= 0 && !found.lane.points.some((point) => point.tick >= leftTick && point.tick < fromTick)) {
        const value = evaluateAutomation(found.lane.points, leftTick, found.lane.interp);
        if (value !== undefined) guarded.unshift({ tick: leftTick, value });
    }
    if (!found.lane.points.some((point) => point.tick > toTick && point.tick <= rightTick)) {
        const value = evaluateAutomation(found.lane.points, rightTick, found.lane.interp);
        if (value !== undefined) guarded.push({ tick: rightTick, value });
    }
    return { verbs: [{ kind: 'setAutomationRange', laneId, fromTick, toTick, points: guarded }] };
}

export function thinAutomation(arrangement: Arrangement, laneId: string, factor = 20): OpResult {
    const found = locateAutomationLane(arrangement, laneId);
    if (!found) return { verbs: [], rejected: `no automation lane "${laneId}"` };
    const descriptor = descriptorForLane(arrangement, found.lane);
    if (descriptor?.toggled || found.lane.points.length < 3) return { verbs: [] };
    return { verbs: [{ kind: 'setAutomationRange', laneId, fromTick: found.lane.points[0]!.tick, toTick: found.lane.points.at(-1)!.tick, points: thinAutomationPoints(found.lane.points, factor) }] };
}
