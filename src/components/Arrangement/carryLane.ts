/**
 * A track carried up or down by its head, a group with all in it. It goes with
 * the hand, and the others make room where it would land. Held still on the
 * middle of another it goes together with that one, as two icons on a phone do:
 * into the group it is on, or into a new one of the two.
 */

import { groupsOf, isAside, isGroup, membersOf, placeTrack } from '../../song/groups';
import type { ArrangementTrack } from '../../song/types';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { isFolded, together } from './groupLanes';

/** Where a hand on the header takes it, once it has gone far enough to tell. */
export interface Pull {
    move: (event: PointerEvent) => void;
    end: (kept: boolean) => void;
}

/** How long a hand stands on the middle of a lane before the two go together: passing over it is not meant. */
const STANDS_MS = 320;
/** The middle of a lane: this much of its height at either end is not. */
const EDGE = 0.25;

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

export function carryLane(header: HTMLElement, pointerId: number, trackId: string, startY: number): Pull | null {
    const tracks = useArrangementStore.getState().arrangement?.tracks ?? [];
    const row = header.closest<HTMLElement>('[data-track-id]');
    if (!row?.parentElement || !tracks.some((track) => idOf(track) === trackId)) return null;
    const lanes = row.parentElement;
    const carried = new Set([trackId, ...membersOf(tracks, trackId).map(idOf)]);
    const rows = [...lanes.querySelectorAll<HTMLElement>(':scope > [data-track-id]')].flatMap((element) => {
        const track = tracks.find((item) => idOf(item) === element.dataset.trackId);
        return track ? [{ element, id: idOf(track), into: track.into, place: element.getBoundingClientRect() }] : [];
    });
    const own = rows.filter(({ id }) => carried.has(id));
    const rest = rows.filter(({ id }) => !carried.has(id));
    const height = own.reduce((sum, { place }) => sum + place.height, 0);
    const top = own[0]!.place.top;
    /** The tracks that stay, in order. */
    const staying = tracks.map(idOf).filter((id) => !carried.has(id));
    /** The first that stays behind the track `id`, and behind all in it. */
    const behind = (id: string, all: boolean) => staying.find((next, at) => at > staying.indexOf(id) && !(all && groupsOf(tracks, next).includes(id)));

    /** Where it would go, let go now. */
    let landing: { before?: string; into?: string } | null = null;
    /** The lane the hand stands on, and whether it has stood there long enough. */
    let on: string | null = null;
    let joined = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    /** How many of those that stay lie above it. */
    let at = 0;

    // Only now: a pointer taken on the press would take the double click from the name.
    try { header.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ }
    for (const { element } of own) element.classList.add('is-carried');
    lanes.classList.add('is-sorting');

    /** The lane that would take it in: the one it goes together with, or the head of the group it would land in. */
    const show = () => {
        const takes = joined ? on : landing && landing.into !== rows.find(({ id }) => id === trackId)!.into ? landing.into : undefined;
        rest.forEach(({ element, id, place }, index) => {
            const by = joined ? 0 : place.top > top && index < at ? -height : place.top < top && index >= at ? height : 0;
            element.style.transform = by ? `translateY(${by}px)` : '';
            element.classList.toggle('is-taking', id === takes);
        });
        row.classList.toggle('is-joining', joined);
    };
    const stand = (lane: string | null) => {
        if (lane === on) return;
        clearTimeout(timer);
        on = lane;
        joined = false;
        // Into the group it is in already is nowhere new, and what stands beside the song goes together with nothing.
        if (lane && !isAside(tracks, lane) && !isAside(tracks, trackId) && lane !== rows.find(({ id }) => id === trackId)!.into) timer = setTimeout(() => { joined = true; show(); }, STANDS_MS);
    };

    return {
        move(event) {
            const y = event.clientY;
            for (const { element } of own) element.style.transform = `translateY(${y - startY}px)`;
            const index = rest.findIndex(({ place }) => y >= place.top && y < place.bottom);
            const lane = rest[index];
            if (!lane) {
                const last = rest.at(-1);
                const first = rest[0];
                landing = last && y >= last.place.bottom && y >= top + height ? {} : first && y < first.place.top && y < top ? { before: first.id } : null;
                at = landing ? (landing.before === undefined ? rest.length : 0) : rest.filter(({ place }) => place.top < top).length;
                stand(null);
                return show();
            }
            const part = (y - lane.place.top) / lane.place.height;
            const open = isGroup(tracks, lane.id) && !isFolded(lane.id);
            const under = part >= 0.5;
            at = index + (under ? 1 : 0);
            landing = !under ? { before: lane.id, into: lane.into } : open ? { before: behind(lane.id, false), into: lane.id } : { before: behind(lane.id, true), into: lane.into };
            // Once together they stay so for as long as the hand is on that lane.
            stand((on === lane.id && joined) || (part > EDGE && part < 1 - EDGE) ? lane.id : null);
            show();
        },
        end(kept) {
            clearTimeout(timer);
            for (const { element } of rows) {
                element.style.transform = '';
                element.classList.remove('is-carried', 'is-taking', 'is-joining');
            }
            lanes.classList.remove('is-sorting');
            const { arrangement, apply } = useArrangementStore.getState();
            if (!kept || !arrangement) return;
            const verbs: Verb[] = joined && on
                ? isGroup(tracks, on) ? placeTrack(arrangement, trackId, behind(on, true), on) : together(arrangement, [on, trackId]).verbs
                : landing ? placeTrack(arrangement, trackId, landing.before, landing.into) : [];
            if (verbs.length) apply(verbs);
        },
    };
}
