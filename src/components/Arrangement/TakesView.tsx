/**
 * The takes of a track, open under its lane, the oldest first. Swipe over one
 * and it is heard there, in place of what was; press one and it is heard where
 * the hand is, as far as the choice there reaches. What is not heard is veiled,
 * so the bright line through them all is the lane above.
 */

import { useMemo, type PointerEvent as ReactPointerEvent } from 'react';
import { heardOfTakes, pickTake, takeRows, type Choice } from '../../song/takes';
import { timebase } from '../../song/time';
import type { Arrangement, ArrangementClip, ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { dragEdit } from '../PianoRoll/dragEdit';
import { ClipPicture } from './ClipPicture';
import { clipGeometry, partInSight, type Part } from './geometry';
import { TAKE_HEIGHT } from './takeLane';

const endOf = (clip: ArrangementClip): number => clip.startTick + clip.lengthTick;
/** Room above and below a take in its row. */
const EDGE = 2;

export function TakesView({ arrangement, track, pxPerTick, sight }: {
    arrangement: Arrangement;
    track: ArrangementTrack;
    pxPerTick: number;
    /** What of the lane is in sight, in pixels from its start. */
    sight: Part;
}) {
    const trackId = track.id ?? track.ref;
    const rows = useMemo(() => takeRows(arrangement, track), [arrangement, track]);
    const heard = useMemo(() => heardOfTakes(arrangement, track, 0, Math.max(0, ...track.clips.map(endOf))), [arrangement, track]);
    const tb = timebase(arrangement);

    /** The stretch around a tick in which one take is heard, no further than `take` is. */
    const choiceAt = (take: ArrangementClip, tick: number): [number, number] => {
        const at = heard.find((one) => one.from <= tick && tick < one.to);
        return at ? [at.from, at.to] : [take.startTick, endOf(take)];
    };
    const swipe = (event: ReactPointerEvent<HTMLElement>, take: ArrangementClip) => {
        const { arrangement: base, isGestureOpen, mintId } = useArrangementStore.getState();
        const own = base?.tracks.find((item) => (item.id ?? item.ref) === trackId);
        if (event.button !== 0 || !base || !own || isGestureOpen()) return;
        event.stopPropagation();
        const field = event.currentTarget.closest('.arrangement-takes__field')!;
        const context = useEditingContextStore.getState();
        const step = gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, pxPerTick);
        const anchors = heard.flatMap(({ from, to }) => [from, to]);
        const tickAt = (hand: { clientX: number }) => (hand.clientX - field.getBoundingClientRect().left) / pxPerTick;
        const snapped = (rawTick: number, free: boolean) => Math.round(Math.max(0, snapTimeline({ rawTick, gridUnitTicks: step, anchorTicks: anchors, pxPerTick, mode: context.snapMode, invert: free }).tick));
        const pressed = tickAt(event);
        // The same clips all the way of one swipe.
        const ids: string[] = [];
        const pick = (from: number, to: number) => {
            let next = 0;
            return pickTake(base, own, take, from, to, (prefix) => ids[next++] ??= mintId(prefix));
        };
        let [from, to] = [0, 0];
        dragEdit(event, {
            label: 'Choose take',
            on: 'arrangement',
            edit: (hand) => {
                const free = hand.ctrlKey || hand.metaKey;
                [from, to] = [snapped(pressed, free), snapped(tickAt(hand), free)].sort((a, b) => a - b) as [number, number];
                return pick(from, to);
            },
            end: ({ dragged, kept }) => {
                if (!kept) return;
                if (!dragged) {
                    [from, to] = choiceAt(take, pressed);
                    useArrangementStore.getState().apply(pick(from, to));
                }
                // It stays chosen: the keys go on from here.
                if (to > from) useEditingContextStore.getState().setSelection('arrangement', { timeRange: { fromTick: from, toTick: to, trackIds: [trackId] } });
            },
        });
    };
    /** From the keys: all of it. */
    const pickAll = (take: ArrangementClip) => {
        const store = useArrangementStore.getState();
        if (store.arrangement) store.apply(pickTake(store.arrangement, track, take, take.startTick, endOf(take), store.mintId));
    };

    if (!rows.length) return null;
    const height = TAKE_HEIGHT - 2 * EDGE;
    return (
        <>
            <div className="arrangement-takes__header" aria-hidden="true">{rows.map((_, at) => <span key={at} style={{ height: TAKE_HEIGHT }}>{at + 1}</span>)}</div>
            <div className="arrangement-takes__field" role="group" aria-label={`Takes of ${track.name ?? track.ref}`} style={{ height: rows.length * TAKE_HEIGHT }}>
                {rows.map((takes, row) => takes.map((take) => {
                    const source = arrangement.sources?.[take.sourceId];
                    const place = clipGeometry(take.startTick, take.lengthTick, 0, pxPerTick);
                    if (!source || place.left > sight.left + sight.width || place.left + place.width < sight.left) return null;
                    const mine = heard.filter((one) => one.take === take);
                    const all = mine.length === 1 && mine[0]!.from === take.startTick && mine[0]!.to === endOf(take);
                    const name = `Take ${row + 1}`;
                    return (
                        <button
                            key={take.id} type="button" className="arrangement-take" data-take-id={take.id}
                            aria-label={name} aria-pressed={all ? true : mine.length ? 'mixed' : false}
                            style={{ left: place.left, top: row * TAKE_HEIGHT + EDGE, width: place.width, height }}
                            onPointerDown={(event) => swipe(event, take)}
                            onClick={(event) => { if (event.detail === 0) pickAll(take); }}
                        >
                            <ClipPicture clip={take} source={source} width={place.width} height={height} part={partInSight(place, sight)} above={3} below={3} named={false} timebase={tb} name={name} />
                            {silentParts(take, mine).map(([from, to]) => <span key={from} className="arrangement-take__veil" style={{ left: (from - take.startTick) * pxPerTick, width: (to - from) * pxPerTick }} />)}
                            {mine.map(({ from, to }) => <span key={from} className="arrangement-take__heard" style={{ left: (from - take.startTick) * pxPerTick, width: (to - from) * pxPerTick }} />)}
                        </button>
                    );
                }))}
            </div>
        </>
    );
}

/** Where a take is not heard. */
function silentParts(take: ArrangementClip, heard: readonly Choice[]): [number, number][] {
    const edges = [take.startTick, ...heard.flatMap(({ from, to }) => [from, to]), endOf(take)];
    const parts: [number, number][] = [];
    for (let at = 0; at < edges.length; at += 2) if (edges[at + 1]! > edges[at]!) parts.push([edges[at]!, edges[at + 1]!]);
    return parts;
}
