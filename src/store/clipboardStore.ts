import { create } from 'zustand';
import { partOfLine } from '../song/lines';
import { heardOf, partOf } from '../song/rounds';
import type { Arrangement, ArrangementClip, ArrangementNote, AutomationPoint } from '../song/types';
import type { ObjectSelection } from './editingContextStore';

interface ClipboardClip extends Omit<ArrangementClip, 'id' | 'startTick'> { offsetTick: number }
interface ClipboardNote extends Omit<ArrangementNote, 'id' | 'tick'> { offsetTick: number; sourceClipId: string }
/** `line`: which line of its track it is of, for a track that has lines of its own. */
interface ClipboardAutomationPoint extends AutomationPoint { offsetTick: number; sourceLaneId: string; line: number }
export interface ClipboardBucket {
    sourceTrackId: string;
    /** How many tracks it is below the first one. */
    below: number;
    clips: ClipboardClip[];
    notes: ClipboardNote[];
    automationPoints: ClipboardAutomationPoint[];
}
export interface CutBuffer {
    originTick: number;
    durationTick: number;
    buckets: ClipboardBucket[];
    /** Taken as a stretch of time: the tracks it goes over, as they lie below its first one, those with nothing in it too. It is put down with its silence, in the place of what is there. */
    stretch?: { firstTrackId: string; below: number[] };
}
interface ClipboardSummary {
    clips: number;
    notes: number;
    automationPoints: number;
    durationTick: number;
    sourceTrackIds: string[];
}

function pointIdentity(laneId: string, tick: number): string[] {
    return [`${laneId}:${tick}`, `${laneId}@${tick}`, `${laneId}/${tick}`];
}

/** BC-27: capture model copies at one global origin, never live ids. */
export function captureCutBuffer(arrangement: Arrangement, selection: ObjectSelection, focusedClipId?: string | null): CutBuffer | null {
    const range = selection.timeRange;
    const trackFilter = range?.trackIds.length ? new Set(range.trackIds) : null;
    const candidates: Array<{ trackId: string; position: number; kind: 'clip' | 'note' | 'point'; value: ArrangementClip | ArrangementNote | AutomationPoint; sourceClipId?: string; sourceLaneId?: string; line?: number }> = [];
    for (const track of arrangement.tracks) {
        const trackId = track.id ?? track.ref;
        if (trackFilter && !trackFilter.has(trackId)) continue;
        for (const clip of track.clips) {
            if (range) {
                const from = Math.max(range.fromTick, clip.startTick);
                const to = Math.min(range.toTick, clip.startTick + clip.lengthTick);
                if (to > from) candidates.push({ trackId, position: from, kind: 'clip', value: partOf(arrangement, clip, from, to) });
            } else if (clip.id && selection.clipIds.includes(clip.id)) candidates.push({ trackId, position: clip.startTick, kind: 'clip', value: clip });
        }
        for (const clip of track.clips) {
            if (!clip.id || (focusedClipId && clip.id !== focusedClipId)) continue;
            const source = arrangement.sources?.[clip.sourceId];
            if (source?.kind !== 'midi') continue;
            for (const note of source.notes) if (note.id && selection.noteIds.includes(note.id)) {
                candidates.push({ trackId, position: heardOf(note, clip)[0]?.tick ?? clip.startTick + note.tick - (clip.sourceStart ?? 0), kind: 'note', value: note, sourceClipId: clip.id });
            }
        }
        for (const [line, lane] of (track.automation ?? []).entries()) for (const point of range ? partOfLine(lane, range.fromTick, range.toTick) : lane.points) {
            if (lane.id && (range || selection.automationPointIds.some((id) => pointIdentity(lane.id!, point.tick).includes(id)))) candidates.push({ trackId, position: point.tick, kind: 'point', value: point, sourceLaneId: lane.id, line });
        }
    }
    if (!candidates.length) return null;
    const originTick = range ? range.fromTick : Math.min(...candidates.map((item) => item.position));
    const order = arrangement.tracks.map((track) => track.id ?? track.ref);
    const lanes = order.flatMap((id, at) => (range ? !trackFilter || trackFilter.has(id) : candidates.some((item) => item.trackId === id)) ? [at] : []);
    const first = lanes[0]!;
    const buckets: ClipboardBucket[] = [];
    for (const item of candidates) {
        let bucket = buckets.find((entry) => entry.sourceTrackId === item.trackId);
        if (!bucket) { bucket = { sourceTrackId: item.trackId, below: order.indexOf(item.trackId) - first, clips: [], notes: [], automationPoints: [] }; buckets.push(bucket); }
        if (item.kind === 'clip') {
            const clip = item.value as ArrangementClip;
            const { id: _id, startTick, ...copy } = clip;
            bucket.clips.push({ ...structuredClone(copy), offsetTick: startTick - originTick });
        } else if (item.kind === 'note') {
            const note = item.value as ArrangementNote;
            const { id: _id, tick: _tick, ...copy } = note;
            bucket.notes.push({ ...copy, offsetTick: item.position - originTick, sourceClipId: item.sourceClipId! });
        } else {
            const point = item.value as AutomationPoint;
            bucket.automationPoints.push({ ...point, offsetTick: point.tick - originTick, sourceLaneId: item.sourceLaneId!, line: item.line! });
        }
    }
    const end = Math.max(...candidates.map((item) => item.kind === 'clip' ? item.position + (item.value as ArrangementClip).lengthTick : item.kind === 'note' ? item.position + (item.value as ArrangementNote).durTick : item.position));
    if (range) return { originTick, durationTick: Math.max(1, range.toTick - range.fromTick), buckets, stretch: { firstTrackId: order[first]!, below: lanes.map((at) => at - first) } };
    return { originTick, durationTick: Math.max(1, end - originTick), buckets };
}

interface ClipboardState {
    buffer: CutBuffer | null;
    pasteCount: number;
    lastPastePos: number | null;
    /** Where the playhead was put when this was taken, and whether it is still in the song, as a copy leaves it. */
    taken: { playhead: number; stays: boolean } | null;
    setBuffer: (buffer: CutBuffer | null, taken?: ClipboardState['taken']) => void;
    notePasteAttempt: (position: number) => number;
    resetPasteContext: () => void;
    summary: () => ClipboardSummary;
}

export const useClipboardStore = create<ClipboardState>((set, get) => ({
    buffer: null,
    pasteCount: 0,
    lastPastePos: null,
    taken: null,
    setBuffer: (buffer, taken = null) => set({ buffer, pasteCount: 0, lastPastePos: null, taken }),
    notePasteAttempt: (position) => {
        const state = get();
        const count = state.lastPastePos === position ? state.pasteCount : 0;
        set({ pasteCount: count + 1, lastPastePos: position });
        return count;
    },
    resetPasteContext: () => set({ pasteCount: 0, lastPastePos: null }),
    summary: () => {
        const buffer = get().buffer;
        return {
            clips: buffer?.buckets.reduce((n, bucket) => n + bucket.clips.length, 0) ?? 0,
            notes: buffer?.buckets.reduce((n, bucket) => n + bucket.notes.length, 0) ?? 0,
            automationPoints: buffer?.buckets.reduce((n, bucket) => n + bucket.automationPoints.length, 0) ?? 0,
            durationTick: buffer?.durationTick ?? 0,
            sourceTrackIds: buffer?.buckets.map((bucket) => bucket.sourceTrackId) ?? [],
        };
    },
}));

export function pasteOffset(position: number, count: number, duration: number, grid: number): number {
    if (count === 0) return 0;
    const raw = position + duration * count;
    return Math.ceil(raw / Math.max(1, grid)) * Math.max(1, grid) - position;
}
