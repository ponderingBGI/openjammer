/**
 * Tracks put together: a group is a track that others go `into`. Their sound
 * goes through it, so it has one level, one place between left and right, and
 * the effects that stand on it. Its tracks lie right under it. A group with
 * nothing left in it goes.
 */

import type { Arrangement, ArrangementTrack } from './types';
import type { Verb } from './verbs';

type Tracks = readonly ArrangementTrack[];

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

interface TrackGroupIndex {
    readonly length: number;
    readonly into: ReadonlyMap<string, string | undefined>;
    readonly groupIds: ReadonlySet<string>;
    readonly aloneIds: ReadonlySet<string>;
    readonly sharedIds: ReadonlySet<string>;
    readonly groupsCache: Map<string, readonly string[]>;
    membersByGroup: Map<string, ArrangementTrack[]> | null;
}

const trackGroupCache = new WeakMap<Tracks, TrackGroupIndex>();

function groupIndex(tracks: Tracks): TrackGroupIndex {
    let cached = trackGroupCache.get(tracks);
    if (!cached || cached.length !== tracks.length) {
        const into = new Map<string, string | undefined>();
        const groupIds = new Set<string>();
        const aloneIds = new Set<string>();
        const sharedIds = new Set<string>();
        for (let i = 0; i < tracks.length; i++) {
            const track = tracks[i]!;
            const id = idOf(track);
            into.set(id, track.into);
            if (track.into !== undefined) groupIds.add(track.into);
            if (track.aside === true || track.shared === true) aloneIds.add(id);
            if (track.shared === true) sharedIds.add(id);
        }
        cached = { length: tracks.length, into, groupIds, aloneIds, sharedIds, groupsCache: new Map(), membersByGroup: null };
        trackGroupCache.set(tracks, cached);
    }
    return cached;
}

function cachedGroupsOf(index: TrackGroupIndex, id: string): readonly string[] {
    let way = index.groupsCache.get(id);
    if (!way) {
        const built: string[] = [];
        for (let up = index.into.get(id); up !== undefined && index.into.has(up) && up !== id && !built.includes(up); up = index.into.get(up)) {
            built.push(up);
        }
        way = built;
        index.groupsCache.set(id, way);
    }
    return way;
}

/** Whether a track goes together with no other: it stands beside the song, or is what the others share. */
export const isAlone = (tracks: Tracks, id: string): boolean => groupIndex(tracks).aloneIds.has(id);

/** Whether other tracks go into the track `id`. */
export const isGroup = (tracks: Tracks, id: string): boolean => groupIndex(tracks).groupIds.has(id);

/** Whether what the track `id` plays comes from other tracks, so that it takes no clips: a group, or an effect they share. */
export const hearsOthers = (tracks: Tracks, id: string): boolean => {
    const idx = groupIndex(tracks);
    return idx.groupIds.has(id) || idx.sharedIds.has(id);
};

/** The groups the track `id` is in, the nearest first. */
export function groupsOf(tracks: Tracks, id: string): string[] {
    return [...cachedGroupsOf(groupIndex(tracks), id)];
}

/** All that is in the group `id`, also in groups inside it, in the order of the lanes. */
export function membersOf(tracks: Tracks, id: string): ArrangementTrack[] {
    const idx = groupIndex(tracks);
    if (!idx.membersByGroup) {
        const byGroup = new Map<string, ArrangementTrack[]>();
        for (let i = 0; i < tracks.length; i++) {
            const track = tracks[i]!;
            const ups = cachedGroupsOf(idx, idOf(track));
            for (let j = 0; j < ups.length; j++) {
                const group = ups[j]!;
                let list = byGroup.get(group);
                if (!list) byGroup.set(group, (list = []));
                list.push(track);
            }
        }
        idx.membersByGroup = byGroup;
    }
    return [...(idx.membersByGroup.get(id) ?? [])];
}

/** Those of `ids` whose group is not among them too: what is done to a group is done to all in it. */
function topmost(tracks: Tracks, ids: readonly string[]): string[] {
    return tracks.map(idOf).filter((id) => ids.includes(id) && !groupsOf(tracks, id).some((group) => ids.includes(group)));
}

/** The moves that put the lanes in the order `wanted`. */
function inOrder(now: readonly string[], wanted: readonly string[]): Verb[] {
    const order = [...now];
    return wanted.flatMap((trackId, index): Verb[] => {
        const at = order.indexOf(trackId);
        if (at === index) return [];
        order.splice(at, 1);
        order.splice(index, 0, trackId);
        return [{ kind: 'moveTrack', trackId, index }];
    });
}

/** The groups that would be left with nothing in them once `changed` tracks are where it says, or gone (`null`). */
function emptied(tracks: Tracks, changed: ReadonlyMap<string, string | undefined | null>): Verb[] {
    const gone = new Set([...changed].flatMap(([id, into]) => (into === null ? [id] : [])));
    const left = new Map(tracks.map((track) => [idOf(track), changed.has(idOf(track)) ? changed.get(idOf(track)) ?? undefined : track.into]));
    const had = new Set(tracks.flatMap((track) => (track.into === undefined ? [] : [track.into])));
    const verbs: Verb[] = [];
    for (let again = true; again;) {
        again = false;
        for (const group of had) {
            const track = tracks.find((item) => idOf(item) === group);
            if (!track || gone.has(group) || track.clips.length || [...left].some(([id, into]) => into === group && !gone.has(id))) continue;
            gone.add(group);
            verbs.push({ kind: 'removeTrack', trackId: group });
            again = true;
        }
    }
    return verbs;
}

/** Put the tracks `ids` together in a new group, `group`, where the first of them lies. One alone is no group. */
export function groupTracks({ tracks }: Arrangement, ids: readonly string[], group: ArrangementTrack & { id: string }): Verb[] {
    const top = topmost(tracks, ids.filter((id) => !isAlone(tracks, id)));
    if (top.length < 2) return [];
    const inside = new Set(top.flatMap((id) => [id, ...membersOf(tracks, id).map(idOf)]));
    const now = tracks.map(idOf);
    const at = now.indexOf(top[0]!);
    // Within a group they all share, the new one is in that.
    const ups = top.map((id) => groupsOf(tracks, id));
    const into = ups[0]!.find((up) => ups.every((way) => way.includes(up)));
    const with_ = [...now.slice(0, at), group.id, ...now.slice(at)];
    const wanted = [...now.slice(0, at).filter((id) => !inside.has(id)), group.id, ...now.filter((id) => inside.has(id)), ...now.slice(at).filter((id) => !inside.has(id))];
    return [
        { kind: 'addTrack', index: at, track: { ...group, ...(into === undefined ? {} : { into }) } },
        ...top.map((trackId): Verb => ({ kind: 'setTrackInto', trackId, into: group.id })),
        ...inOrder(with_, wanted),
        ...emptied(tracks, new Map(top.map((id) => [id, group.id]))),
    ];
}

/** Take the groups among `ids` apart: their tracks stay where they are, in what the group was in. */
export function ungroupTracks({ tracks }: Arrangement, ids: readonly string[]): Verb[] {
    return topmost(tracks, ids).filter((id) => isGroup(tracks, id)).flatMap((id): Verb[] => {
        const group = tracks.find((track) => idOf(track) === id)!;
        return [
            ...tracks.filter((track) => track.into === id).map((track): Verb => ({ kind: 'setTrackInto', trackId: idOf(track), into: group.into })),
            ...(group.clips.length ? [] : [{ kind: 'removeTrack', trackId: id } as const]),
        ];
    });
}

/** Take the tracks `ids` away, a group with all in it. */
export function removeTracks({ tracks }: Arrangement, ids: readonly string[]): Verb[] {
    const gone = new Set(ids.flatMap((id) => [id, ...membersOf(tracks, id).map(idOf)]));
    // Those inside first: undone, the group is there before what goes into it.
    const inside = [...gone].sort((a, b) => groupsOf(tracks, b).length - groupsOf(tracks, a).length);
    return [...inside.map((trackId): Verb => ({ kind: 'removeTrack', trackId })), ...emptied(tracks, new Map([...gone].map((id) => [id, null])))];
}

/** Put the track `id`, a group with all in it, before the lane `before` (behind all with none), in the group `into`. */
export function placeTrack({ tracks }: Arrangement, id: string, before: string | undefined, group: string | undefined): Verb[] {
    const track = tracks.find((item) => idOf(item) === id);
    const into = !track || isAlone(tracks, id) ? undefined : group;
    const moved = [id, ...membersOf(tracks, id).map(idOf)];
    if (!track || (before !== undefined && moved.includes(before)) || (into !== undefined && moved.includes(into))) return [];
    const now = tracks.map(idOf);
    const rest = now.filter((item) => !moved.includes(item));
    const at = before === undefined ? rest.length : rest.indexOf(before);
    return [
        ...(track.into === into ? [] : [{ kind: 'setTrackInto', trackId: id, into } as const]),
        ...inOrder(now, [...rest.slice(0, at), ...now.filter((item) => moved.includes(item)), ...rest.slice(at)]),
        ...(track.into === into ? [] : emptied(tracks, new Map([[id, into]]))),
    ];
}
