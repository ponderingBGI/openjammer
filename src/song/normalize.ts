// Deterministic, idempotent v2 identity stamping.

import type {
    Arrangement,
    ArrangementClip,
    ArrangementNote,
    ArrangementTrack,
    AutomationLane,
    Location,
    Source,
} from './types';

const keyCollator = new Intl.Collator();

function notePrefixOf(id: string): { prefix: string; index: number } | null {
    const len = id.length;
    if (len < 4) return null;
    const last = id.charCodeAt(len - 1) - 48;
    if (last < 0 || last > 9) return null;
    let start = len - 1;
    while (start > 2) {
        const d = id.charCodeAt(start - 1) - 48;
        if (d < 0 || d > 9) break;
        start--;
    }
    if (id.charCodeAt(start - 1) !== 110 || id.charCodeAt(start - 2) !== 46) return null;
    if (len - start > 1 && id.charCodeAt(start) === 48) return null;
    let num = 0;
    for (let k = start; k < len; k++) num = num * 10 + (id.charCodeAt(k) - 48);
    return { prefix: id.slice(0, start), index: num };
}

function isCanonicalNoteId(id: string | undefined, sourceId: string, expectedIndex: number): boolean {
    if (!id) return false;
    const slen = sourceId.length;
    if (id.length <= slen + 2 || id.charCodeAt(slen) !== 46 || id.charCodeAt(slen + 1) !== 110) return false;
    const start = slen + 2;
    if (id.length - start > 1 && id.charCodeAt(start) === 48) return false;
    let num = 0;
    for (let k = start; k < id.length; k++) {
        const d = id.charCodeAt(k) - 48;
        if (d < 0 || d > 9) return false;
        num = num * 10 + d;
    }
    if (num !== expectedIndex) return false;
    for (let k = slen - 1; k >= 0; k--) {
        if (id.charCodeAt(k) !== sourceId.charCodeAt(k)) return false;
    }
    return true;
}

class IdMint {
    private readonly seen = new Set<string>();
    private readonly noteRanges = new Map<string, number>();
    private readonly seenNotePrefixes = new Set<string>();
    private trackPrefixes = true;
    private counter: number;

    constructor(counter = 0) {
        this.counter = Math.max(0, Math.floor(counter));
    }

    /** After all sources are normalized, no further note ranges will be reserved. */
    finishSources(): void {
        this.trackPrefixes = false;
    }

    private has(id: string): boolean {
        if (this.seen.has(id)) return true;
        if (this.noteRanges.size === 0) return false;
        const parsed = notePrefixOf(id);
        if (!parsed) return false;
        const count = this.noteRanges.get(parsed.prefix);
        return count !== undefined && parsed.index < count;
    }

    private record(id: string): void {
        this.seen.add(id);
        if (this.trackPrefixes) {
            const parsed = notePrefixOf(id);
            if (parsed) this.seenNotePrefixes.add(parsed.prefix);
        }
    }

    /** Reserve canonical `${sourceId}.n0..count-1` in O(1) when no prior id shares that prefix. */
    tryReserveNoteRange(sourceId: string, count: number): boolean {
        if (count === 0) return true;
        const prefix = `${sourceId}.n`;
        if (this.noteRanges.has(prefix) || this.seenNotePrefixes.has(prefix)) return false;
        this.noteRanges.set(prefix, count);
        return true;
    }

    take(existing: string | undefined, fallback: string): string {
        let id = existing && existing.length > 0 ? existing : fallback;
        if (this.has(id)) {
            let n = 2;
            while (this.has(`${id}#${n}`)) n++;
            id = `${id}#${n}`;
        }
        this.record(id);
        return id;
    }

    takeIndexed(existing: string | undefined, prefix: string, index: number): string {
        if (existing && existing.length > 0) {
            if (!this.has(existing)) {
                this.record(existing);
                return existing;
            }
            return this.take(existing, existing);
        }
        return this.take(undefined, `${prefix}${index}`);
    }

    midiSourceId(): string {
        let id: string;
        do id = `src:midi:m${this.counter++}`;
        while (this.has(id));
        this.record(id);
        return id;
    }

    get nextCounter(): number {
        return this.counter;
    }
}

function stableClips(clips: ArrangementClip[]): ArrangementClip[] {
    let sorted = true;
    for (let i = 1; i < clips.length; i++) {
        if (clips[i]!.startTick < clips[i - 1]!.startTick) {
            sorted = false;
            break;
        }
    }
    if (sorted) return clips;
    return clips
        .map((clip, index) => ({ clip, index }))
        .sort((a, b) => a.clip.startTick - b.clip.startTick || a.index - b.index)
        .map(({ clip }) => clip);
}

function normalizeLane(lane: AutomationLane, mint: IdMint, trackId: string, index: number): AutomationLane {
    let alreadyCanonical = true;
    let prevTick = -1;
    for (let i = 0; i < lane.points.length; i++) {
        const tick = lane.points[i]!.tick;
        if (tick < 0 || !Number.isInteger(tick) || tick <= prevTick) {
            alreadyCanonical = false;
            break;
        }
        prevTick = tick;
    }
    let points: AutomationLane['points'];
    if (alreadyCanonical) {
        points = lane.points.map((point) => ({ ...point }));
    } else {
        const byTick = new Map<number, AutomationLane['points'][number]>();
        for (const point of lane.points) {
            const tick = Math.max(0, Math.round(point.tick));
            byTick.set(tick, { ...point, tick });
        }
        points = [...byTick.values()].sort((a, b) => a.tick - b.tick);
    }
    const state = lane.state === 'Write' ? 'Off' : lane.state;
    const out: AutomationLane = {
        ...lane,
        id: mint.takeIndexed(lane.id, `${trackId}.a`, index),
        points,
    };
    if (state === undefined || state === 'Play') delete out.state;
    else out.state = state;
    return out;
}

function normalizeTrack(
    track: ArrangementTrack,
    mint: IdMint,
    index: number,
    sourceAliases: ReadonlyMap<string, string>,
): ArrangementTrack {
    const id = mint.takeIndexed(track.id, 't', index);
    const orderedClips = stableClips(track.clips);
    const clipPrefix = `${id}.c`;
    const clips = new Array<ArrangementClip>(orderedClips.length);
    const hasAliases = sourceAliases.size > 0;
    for (let clipIndex = 0; clipIndex < orderedClips.length; clipIndex++) {
        const clip = orderedClips[clipIndex]!;
        clips[clipIndex] = {
            ...clip,
            id: mint.takeIndexed(clip.id, clipPrefix, clipIndex),
            sourceId: hasAliases ? (sourceAliases.get(clip.sourceId) ?? clip.sourceId) : clip.sourceId,
        };
    }
    const out: ArrangementTrack = { ...track, id, clips };
    if (out.gainDb === 0) delete out.gainDb;
    if (out.pan === 0) delete out.pan;
    if (out.solo === false) delete out.solo;
    if (track.automation) out.automation = track.automation.map((lane, i) => normalizeLane(lane, mint, id, i));
    return out;
}

function normalizeLocation(location: Location, mint: IdMint, index: number): Location {
    return { ...location, id: mint.takeIndexed(location.id, 'l', index) };
}

/** Stamp every entity id, position-sort clips, and persist the next source counter. */
export function normalizeArrangement(arr: Arrangement): Arrangement {
    const mint = new IdMint(arr.idCounter ?? 0);
    const sourceAliases = new Map<string, string>();
    const normalizedSources: Record<string, Source> = {};
    const rawSources = arr.sources;
    let sourceCount = 0;
    let needsResort = false;
    if (rawSources) {
        const keys = Object.keys(rawSources);
        let keysSorted = true;
        for (let i = 1; i < keys.length; i++) {
            if (keyCollator.compare(keys[i - 1]!, keys[i]!) > 0) {
                keysSorted = false;
                break;
            }
        }
        if (!keysSorted) keys.sort(keyCollator.compare);
        for (let k = 0; k < keys.length; k++) {
            const key = keys[k]!;
            const source = rawSources[key]!;
            const audioContentId = source.kind === 'audio' ? `src:audio:${source.assetId.toLowerCase()}` : undefined;
            if (audioContentId && normalizedSources[audioContentId]) {
                sourceAliases.set(key, audioContentId);
                sourceAliases.set(source.id, audioContentId);
                continue;
            }
            const preferred =
                source.kind === 'audio'
                    ? audioContentId
                    : source.id || (key.length > 0 ? key : undefined);
            const id = source.kind === 'midi' && !preferred
                ? mint.midiSourceId()
                : mint.takeIndexed(preferred, 's', sourceCount);
            if (id !== key) {
                needsResort = true;
                sourceAliases.set(key, id);
            } else if (sourceAliases.size > 0) {
                sourceAliases.delete(key);
            }
            if (source.id !== id) sourceAliases.set(source.id, id);
            else if (sourceAliases.size > 0) sourceAliases.delete(id);
            if (source.kind === 'midi') {
                const srcNotes = source.notes;
                const notes = new Array<ArrangementNote>(srcNotes.length);
                let allCanonical = true;
                let anyMissing = false;
                for (let i = 0; i < srcNotes.length; i++) {
                    const nid = srcNotes[i]!.id;
                    if (!nid || nid.length === 0) {
                        anyMissing = true;
                    } else if (!isCanonicalNoteId(nid, id, i)) {
                        allCanonical = false;
                        break;
                    }
                }
                if (allCanonical && mint.tryReserveNoteRange(id, srcNotes.length)) {
                    if (anyMissing) {
                        const notePrefix = `${id}.n`;
                        for (let i = 0; i < srcNotes.length; i++) {
                            const note = srcNotes[i]!;
                            notes[i] = note.id ? { ...note } : { ...note, id: `${notePrefix}${i}` };
                        }
                    } else {
                        for (let i = 0; i < srcNotes.length; i++) {
                            notes[i] = { ...srcNotes[i]! };
                        }
                    }
                } else {
                    const notePrefix = `${id}.n`;
                    for (let i = 0; i < srcNotes.length; i++) {
                        const note = srcNotes[i]!;
                        notes[i] = { ...note, id: mint.takeIndexed(note.id, notePrefix, i) };
                    }
                }
                normalizedSources[id] = { ...source, id, notes };
            } else {
                normalizedSources[id] = { ...source, id };
            }
            sourceCount++;
        }
    }

    mint.finishSources();

    const tracks = new Array<ArrangementTrack>(arr.tracks.length);
    for (let i = 0; i < arr.tracks.length; i++) {
        tracks[i] = normalizeTrack(arr.tracks[i]!, mint, i, sourceAliases);
    }
    const out: Arrangement = { ...arr, tracks, idCounter: mint.nextCounter };
    if (sourceCount > 0) {
        if (needsResort) {
            const sorted: Record<string, Source> = {};
            for (const key of Object.keys(normalizedSources).sort(keyCollator.compare)) {
                sorted[key] = normalizedSources[key]!;
            }
            out.sources = sorted;
        } else {
            out.sources = normalizedSources;
        }
    } else {
        delete out.sources;
    }
    if (arr.locations) out.locations = arr.locations.map((location, i) => normalizeLocation(location, mint, i));
    return out;
}
