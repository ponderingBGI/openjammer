/**
 * Takes: clips of a track that lie over each other, of which the highest layer
 * is heard. A take stays whole. Where another than the topmost is to be heard,
 * a pick lies over them all: a part of the take it is of, on a layer above. So
 * choosing one for a stretch never cuts the takes into pieces, and any choice
 * can be made another way.
 *
 * Which clip is a pick is not written down, it is seen: it shows what another
 * clip of its track shows there anyway.
 */

import { partOf, windowOf } from './rounds';
import type { Arrangement, ArrangementClip, ArrangementTrack } from './types';
import type { Verb } from './verbs';

const endOf = (clip: ArrangementClip): number => clip.startTick + clip.lengthTick;
const layerOf = (clip: ArrangementClip): number => clip.layerIndex ?? 0;
const meets = (clip: ArrangementClip, from: number, to: number): boolean => clip.startTick < to && from < endOf(clip);
/** Two places in a sound are the same up to what rounding a tick to a frame makes. */
const SAME = 3;
/** Rounds of one loop begin and end this near each other, in ticks: a 32nd. */
const NEAR = 120;

/** Whether `clip` shows, for as long as it is, what `take` shows there. */
function partIs(arr: Arrangement, clip: ArrangementClip, take: ArrangementClip): boolean {
    if (clip === take || clip.sourceId !== take.sourceId || layerOf(clip) <= layerOf(take) || clip.startTick < take.startTick || endOf(clip) > endOf(take)) return false;
    const [is, would] = [windowOf(clip), windowOf(partOf(arr, take, clip.startTick, endOf(clip)))];
    return is.round === would.round && (is.into ?? 0) === (would.into ?? 0) && Math.abs((is.sourceStart ?? 0) - (would.sourceStart ?? 0)) <= SAME;
}

/** The picks of a track, each with the take it is of. */
export function picksOf(arr: Arrangement, track: ArrangementTrack): ReadonlyMap<ArrangementClip, ArrangementClip> {
    const picks = new Map<ArrangementClip, ArrangementClip>();
    if (!track.clips.some((clip) => clip.layerIndex)) return picks;
    for (const clip of track.clips) {
        const take = layerOf(clip) > 0 ? track.clips.find((other) => partIs(arr, clip, other)) : undefined;
        if (take) picks.set(clip, take);
    }
    return picks;
}

const byLayer = (a: ArrangementClip, b: ArrangementClip): number => layerOf(a) - layerOf(b) || a.startTick - b.startTick;
/** Whether a clip fills half of a stretch, or lies in it by half: less is two that only meet. */
const fills = (clip: ArrangementClip, from: number, to: number): boolean => Math.min(to, endOf(clip)) - Math.max(from, clip.startTick) >= Math.min(to - from, clip.lengthTick) / 2;

/** The takes of a stretch, the oldest layer first: what lies over each other there, or is heard at once. */
export function takesIn(arr: Arrangement, track: ArrangementTrack, from: number, to: number, picks = picksOf(arr, track)): ArrangementClip[] {
    return track.clips.filter((clip) => !picks.has(clip) && !clip.mute && fills(clip, from, to)).sort(byLayer);
}

/**
 * How far the takes reach that were played together with `clip`, one round
 * after the other: they begin or end with it, and one that was stopped early is
 * shorter than the rest. No further than to what else lies there, or was chosen.
 */
function roundsWith(arr: Arrangement, track: ArrangementTrack, clip: ArrangementClip): { from: number; to: number } {
    const [start, end] = [clip.startTick, endOf(clip)];
    let [from, to] = [start, end];
    const picks = picksOf(arr, track);
    if (picks.has(clip)) return { from, to };
    const takes = takesIn(arr, track, from, to, picks);
    for (const take of takes) {
        if (Math.abs(take.startTick - start) <= NEAR) to = Math.max(to, endOf(take));
        if (Math.abs(endOf(take) - end) <= NEAR) from = Math.min(from, take.startTick);
    }
    const [first, last] = [from, to];
    for (const other of track.clips) {
        if (other.mute || takes.includes(other)) continue;
        // The rest of a round that is heard behind a shorter one, or before it, is no choice of its own.
        if (picks.has(other) && ((Math.abs(other.startTick - end) <= NEAR && endOf(other) >= last) || (Math.abs(endOf(other) - start) <= NEAR && other.startTick <= first))) continue;
        if (endOf(other) > end && other.startTick > start) to = Math.min(to, Math.max(end, other.startTick));
        if (other.startTick < start && endOf(other) < end) from = Math.max(from, Math.min(start, endOf(other)));
    }
    return { from, to };
}

/**
 * The stretch in which the takes of `clips` are gone through: where those lie,
 * and on to the ends of the rounds they were played with. Tracks go together,
 * so it goes as far as it can on each that has takes there.
 */
export function stretchOf(arr: Arrangement, clips: readonly ArrangementClip[]): { from: number; to: number } {
    const [start, end] = [Math.min(...clips.map((clip) => clip.startTick)), Math.max(...clips.map(endOf))];
    const reach = arr.tracks.flatMap((track) => {
        const rounds = clips.filter((clip) => track.clips.includes(clip) && takesIn(arr, track, clip.startTick, endOf(clip)).length > 1).map((clip) => roundsWith(arr, track, clip));
        return rounds.length ? [{ from: Math.min(...rounds.map(({ from }) => from)), to: Math.max(...rounds.map(({ to }) => to)) }] : [];
    });
    if (!reach.length) return { from: start, to: end };
    return { from: Math.min(start, Math.max(...reach.map(({ from }) => from))), to: Math.max(end, Math.min(...reach.map(({ to }) => to))) };
}

/** The takes of a track in rows, the oldest first, so that none covers another. Clips that lie alone are in none. */
export function takeRows(arr: Arrangement, track: ArrangementTrack): ArrangementClip[][] {
    const picks = picksOf(arr, track);
    const takes = track.clips.filter((clip) => !clip.mute && !picks.has(clip));
    const rows: ArrangementClip[][] = [];
    for (const take of takes.filter((one) => takes.some((other) => other !== one && fills(other, one.startTick, endOf(one)))).sort(byLayer)) {
        const row = rows.find((those) => !those.some((other) => meets(other, take.startTick, endOf(take))));
        if (row) row.push(take); else rows.push([take]);
    }
    return rows;
}

/** Whether all of a clip lies under others of its track, so nothing of it is heard. */
export function isCovered(track: ArrangementTrack, clip: ArrangementClip): boolean {
    const over = track.clips.filter((other) => !other.mute && layerOf(other) > layerOf(clip) && meets(other, clip.startTick, endOf(clip))).sort((a, b) => a.startTick - b.startTick);
    let until = clip.startTick;
    for (const other of over) if (other.startTick <= until) until = Math.max(until, endOf(other));
    return until >= endOf(clip);
}

/** One stretch of a track, and the take that is heard in it. */
export interface Choice {
    take: ArrangementClip;
    from: number;
    to: number;
}

/** What is heard of the takes between two ticks, in order: none where nothing lies, and more than one where they are heard at once. */
export function heardOfTakes(arr: Arrangement, track: ArrangementTrack, from: number, to: number): Choice[] {
    const picks = picksOf(arr, track);
    const clips = track.clips.filter((clip) => !clip.mute && meets(clip, from, to));
    const edges = [...new Set([from, to, ...clips.flatMap((clip) => [clip.startTick, endOf(clip)])])].filter((tick) => tick >= from && tick <= to).sort((a, b) => a - b);
    const heard: Choice[] = [];
    edges.slice(1).forEach((end, index) => {
        const start = edges[index]!;
        const here = clips.filter((clip) => meets(clip, start, end));
        const top = Math.max(...here.map(layerOf));
        for (const clip of here.filter((one) => layerOf(one) === top)) {
            const take = picks.get(clip) ?? clip;
            const before = heard.find((one) => one.take === take && one.to === start);
            if (before) before.to = end;
            else heard.push({ take, from: start, to: end });
        }
    });
    return heard;
}

/** Let `take` be heard between two ticks, as far as it reaches, in place of what is heard there now. */
export function pickTake(arr: Arrangement, track: ArrangementTrack, take: ArrangementClip, from: number, to: number, mintId: (prefix: string) => string): Verb[] {
    const trackId = track.id ?? track.ref;
    let [start, end] = [Math.max(from, take.startTick), Math.min(to, endOf(take))];
    if (end <= start) return [];
    const picks = picksOf(arr, track);
    const verbs: Verb[] = [];
    const put = (of: ArrangementClip, partFrom: number, partTo: number, layerIndex: number) => {
        verbs.push({ kind: 'addClip', trackId, clip: { ...partOf(arr, of, partFrom, partTo), id: mintId('clip'), layerIndex } });
    };
    const left: Array<() => void> = [];
    for (const [pick, of] of picks) {
        const same = of === take;
        // One that only touches it is part of the same choice when it is of the same take.
        if (!(meets(pick, start, end) || (same && pick.startTick <= end && endOf(pick) >= start))) continue;
        verbs.push({ kind: 'removeClip', clipId: pick.id! });
        if (same) [start, end] = [Math.min(start, pick.startTick), Math.max(end, endOf(pick))];
        else left.push(() => {
            if (pick.startTick < start) put(pick, pick.startTick, start, layerOf(pick));
            if (endOf(pick) > end) put(pick, end, endOf(pick), layerOf(pick));
        });
    }
    for (const rest of left) rest();
    const others = track.clips.filter((clip) => clip !== take && !picks.has(clip) && !clip.mute && meets(clip, start, end));
    const over = Math.max(-1, ...others.map(layerOf));
    if (layerOf(take) <= over) put(take, start, end, over + 1);
    return verbs;
}

/** Which take of how many is heard in a stretch, counted from 0; `at` is undefined where several are. */
export function takeHeard(arr: Arrangement, track: ArrangementTrack, from: number, to: number): { takes: ArrangementClip[]; at: number | undefined } {
    const takes = takesIn(arr, track, from, to);
    if (takes.length < 2) return { takes, at: takes.length ? 0 : undefined };
    // Told where all of them are, if they are together anywhere: one that was
    // stopped early is heard for less long than what goes on under it.
    const [all, until] = [Math.max(from, ...takes.map((take) => take.startTick)), Math.min(to, ...takes.map(endOf))];
    const long = new Map<ArrangementClip, number>();
    for (const one of all < until ? heardOfTakes(arr, track, all, until) : heardOfTakes(arr, track, from, to)) long.set(one.take, (long.get(one.take) ?? 0) + one.to - one.from);
    const [first, second] = [...long].sort((a, b) => b[1] - a[1]);
    const at = first && first[1] !== second?.[1] ? takes.indexOf(first[0]) : -1;
    return { takes, at: at < 0 ? undefined : at };
}

/**
 * The next take of a stretch, or with -1 the one before, round and round. On
 * several tracks they go together: the microphones of one drum kit.
 */
export function stepTake(arr: Arrangement, trackIds: readonly string[], from: number, to: number, way: 1 | -1, mintId: (prefix: string) => string): Verb[] {
    return arr.tracks.filter((track) => trackIds.includes(track.id ?? track.ref)).flatMap((track) => {
        const { takes, at } = takeHeard(arr, track, from, to);
        if (takes.length < 2) return [];
        const next = at === undefined ? (way > 0 ? 0 : takes.length - 1) : (at + way + takes.length) % takes.length;
        return pickTake(arr, track, takes[next]!, from, to, mintId);
    });
}

/** All that lies over or under the clip `clip`, however far that reaches, with it. */
export function stackOf(track: ArrangementTrack, clip: ArrangementClip): ArrangementClip[] {
    const stack = new Set([clip]);
    for (const one of stack) for (const other of track.clips) if (meets(other, one.startTick, endOf(one))) stack.add(other);
    return [...stack];
}

const clipTrackCache = new WeakMap<readonly ArrangementTrack[], { length: number; byClipId: Map<string, { track: ArrangementTrack; clip: ArrangementClip; trackIndex: number; clipIndex: number }> }>();

function clipTrackIndex(tracks: readonly ArrangementTrack[]) {
    let cached = clipTrackCache.get(tracks);
    if (!cached || cached.length !== tracks.length) {
        const byClipId = new Map<string, { track: ArrangementTrack; clip: ArrangementClip; trackIndex: number; clipIndex: number }>();
        for (let ti = 0; ti < tracks.length; ti++) {
            const track = tracks[ti]!;
            const clips = track.clips;
            for (let ci = 0; ci < clips.length; ci++) {
                const clip = clips[ci]!;
                if (clip.id !== undefined && !byClipId.has(clip.id)) byClipId.set(clip.id, { track, clip, trackIndex: ti, clipIndex: ci });
            }
        }
        cached = { length: tracks.length, byClipId };
        clipTrackCache.set(tracks, cached);
    }
    return cached.byClipId;
}

/** The clips `ids`, and with one whose takes were chosen from all of its takes: they are moved, copied, silenced and taken out as one. */
export function withTakes(arr: Arrangement, ids: readonly string[]): string[] {
    const all = new Set(ids);
    if (all.size === 0) return [];
    const byClipId = clipTrackIndex(arr.tracks);
    const byTrack = new Map<number, { track: ArrangementTrack; mine: { clip: ArrangementClip; clipIndex: number }[] }>();
    for (const id of all) {
        const found = byClipId.get(id);
        if (!found) continue;
        let entry = byTrack.get(found.trackIndex);
        if (!entry) byTrack.set(found.trackIndex, (entry = { track: found.track, mine: [] }));
        entry.mine.push({ clip: found.clip, clipIndex: found.clipIndex });
    }
    const trackOrder = [...byTrack.keys()].sort((a, b) => a - b);
    for (const ti of trackOrder) {
        const { track, mine } = byTrack.get(ti)!;
        if (mine.length > 1) mine.sort((a, b) => a.clipIndex - b.clipIndex);
        const picks = picksOf(arr, track);
        if (picks.size) for (const { clip } of mine) {
            const stack = stackOf(track, clip);
            if (stack.some((one) => picks.has(one))) for (const one of stack) all.add(one.id!);
        }
    }
    return [...all];
}

/** Keep only what is heard of the takes `clip` lies among, one clip after the other, and none of the rest. */
export function keepHeard(arr: Arrangement, track: ArrangementTrack, clip: ArrangementClip, mintId: (prefix: string) => string): { verbs: Verb[]; clipIds: string[] } {
    const stack = stackOf(track, clip);
    const [from, to] = [Math.min(...stack.map((one) => one.startTick)), Math.max(...stack.map(endOf))];
    const clipIds: string[] = [];
    const kept = heardOfTakes(arr, track, from, to).map(({ take, ...at }): Verb => {
        const { layerIndex: _, ...part } = partOf(arr, take, at.from, at.to);
        const id = mintId('clip');
        clipIds.push(id);
        return { kind: 'addClip', trackId: track.id ?? track.ref, clip: { ...part, id } };
    });
    return { verbs: [...stack.filter((one) => !one.mute).map((one): Verb => ({ kind: 'removeClip', clipId: one.id! })), ...kept], clipIds };
}
