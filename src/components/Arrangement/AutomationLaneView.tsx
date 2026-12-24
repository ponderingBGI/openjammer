/**
 * The line a dial follows through the song, below its track. It is drawn with the
 * hand: pull across the paper and the line goes where the hand went. Its points
 * come up when the hand is there; a double click puts one more.
 */

import { useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react';
import { IconButton, IconClose, Select, StatusPill } from '@openjammer/oj-ui';
import { nodeName } from '../../engine/registry';
import { addressableTrackParams, descriptorForLane, dialAt, evaluateAutomation, placeOnDial, subscribeTrackParams, trackParamsRevision, type AddressableParam } from '../../song/automation';
import { moveAutomationPoints, setAutomationRange } from '../../song/ops';
import { fewer } from '../../song/turns';
import type { Arrangement, ArrangementTrack, AutomationLane, AutomationPoint } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useGraphStore } from '../../store/graphStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { useSongValue } from '../Nodes/useSongValue';
import { displayName, formatParam } from '../params/paramModel';
import { AUTOMATION_LANE_HEIGHT, glide, placeAtY, showLine, yOnLine } from './automationLine';
import { scrollAtEdge } from './edgeScroll';
import { sayDb, sayPan } from './laneLevel';
import { ownPointerGesture } from './pointerGestureLifetime';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { timebase } from '../../song/time';
import { HINTS } from '../../hints';

/** A hand that went no further than this pressed, and did not draw. */
const DRAWS_PX = 3;

/** Grips nearer to each other than this could not be told apart: closer in, more of them come up. */
const GRIP_PX = 11;

/** The points that have a grip at this zoom. */
function gripped(points: readonly AutomationPoint[], pxPerTick: number): AutomationPoint[] {
    let last = -Infinity;
    return points.filter(({ tick }) => {
        if ((tick - last) * pxPerTick < GRIP_PX) return false;
        last = tick;
        return true;
    });
}

/** The card a dial is on, by its name; a track's own dials are on none. */
function cardOf(ref: string): string {
    const node = useGraphStore.getState().nodes.get(ref.slice(0, ref.lastIndexOf('.')));
    return node ? nodeName(node) : '';
}

/** What a dial holds of its own, for a line that says nothing yet. */
function ownValue(param: AddressableParam, track: ArrangementTrack): number {
    if (param.unit === 'dB') return track.gainDb ?? param.default;
    if (param.unit === 'pan') return track.pan ?? param.default;
    const held = useGraphStore.getState().nodes.get(param.ref.slice(0, param.ref.lastIndexOf('.')))?.data as Record<string, unknown> | undefined;
    const value = held?.[param.name];
    return typeof value === 'number' ? value : param.default;
}

export function AutomationLaneView({ arrangement, track, lane, pxPerTick }: { arrangement: Arrangement; track: ArrangementTrack; lane: AutomationLane; pxPerTick: number }) {
    // The parameters are the patch's: read again when it is rewired.
    const revision = useSyncExternalStore(subscribeTrackParams, trackParamsRevision);
    // A lane may name a control the patch does not have (an old
    // song's node): it still shows its curve, says so on a pill, and its
    // picker offers what it can move.
    const descriptor = descriptorForLane(arrangement, lane) ?? missingTarget(lane);
    const missing = descriptor?.ref === MISSING;
    const params = useMemo(() => (revision >= 0 ? addressableTrackParams(arrangement, track) : []), [arrangement, track, revision]);
    const paramGroups = useMemo(() => [...new Set(params.map((param) => param.label.group))].map((group) => {
        const those = params.filter((param) => param.label.group === group);
        return { group, card: cardOf(those[0]!.ref), those };
    }), [params]);
    const playheadTick = useArrangementStore((state) => state.playheadTick);
    const inSong = useSongValue(lane.ref);
    const fieldRef = useRef<HTMLDivElement>(null);
    const drag = useRef<{ arrangement: Arrangement; startX: number; startY: number; point: AutomationPoint; push: boolean; scale: number; cleanup: () => void } | null>(null);
    const rangeDrag = useRef<{ arrangement: Arrangement; startY: number; points: AutomationPoint[]; from: number; to: number; cleanup: () => void } | null>(null);
    const selectionDrag = useRef<{ from: number; cleanup: () => void } | null>(null);
    const drawing = useRef<{ cleanup: () => void } | null>(null);
    const [range, setRange] = useState<{ from: number; to: number } | null>(null);
    if (!descriptor || !lane.id) return null;
    const smooth = lane.interp === 'Linear';
    const yFor = (value: number) => yOnLine(placeOnDial(descriptor, value));
    const xOf = (event: Pick<PointerEvent, 'clientX'>) => event.clientX - fieldRef.current!.getBoundingClientRect().left;
    const tickAt = (event: Pick<PointerEvent, 'clientX'>) => {
        const rawTick = Math.max(0, xOf(event) / pxPerTick);
        const context = useEditingContextStore.getState();
        const tb = timebase(arrangement);
        const result = snapTimeline({ rawTick, gridUnitTicks: gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, pxPerTick), anchorTicks: arrangement.tracks.flatMap((item) => item.clips.flatMap((clip) => [clip.startTick, clip.startTick + clip.lengthTick])).concat((arrangement.locations ?? []).flatMap((location) => [location.startTick, ...(location.endTick == null ? [] : [location.endTick])])), pxPerTick, mode: context.snapMode, target: context.snapTarget });
        context.setSnapIndicatorTick(result.indicatorTick);
        return Math.round(result.tick);
    };
    const valueAt = (clientY: number) => dialAt(descriptor, placeAtY(clientY - fieldRef.current!.getBoundingClientRect().top));
    /** The value a hand that moved up by `px` takes `value` to: as far on the dial as on the paper. */
    const pulled = (value: number, px: number) => dialAt(descriptor, placeOnDial(descriptor, value) + px / (yOnLine(0) - yOnLine(1)));
    // Before its first point and after its last the dial stays where they have it.
    const path = lane.points.length ? `${[...lane.points].sort((a, b) => a.tick - b.tick).map((point, index, all) => {
        const x = point.tick * pxPerTick;
        const y = yFor(point.value);
        if (index === 0) return `M 0 ${y} H ${x}`;
        return smooth ? glide(descriptor, all[index - 1]!, point).map((at) => `L ${at.tick * pxPerTick} ${yFor(at.value)}`).join(' ') : `H ${x} V ${y}`;
    }).join(' ')} H ${FAR_PX}` : '';
    const live = inSong ?? evaluateAutomation(lane.points, playheadTick, lane.interp) ?? ownValue(descriptor, track);
    const off = lane.state === 'Off';

    /** The line goes where the hand goes; it is as it was before and after. */
    const draw = (event: PointerEvent<HTMLElement>) => {
        const store = useArrangementStore.getState();
        const [fromX, fromY] = [event.clientX, event.clientY];
        let way: AutomationPoint[] = [];
        let last: AutomationPoint | null = null;
        const put = (clientX: number, clientY: number) => {
            const tick = smooth ? Math.round(Math.max(0, xOf({ clientX }) / pxPerTick)) : tickAt({ clientX });
            const [low, high] = [Math.min(tick, last?.tick ?? tick), Math.max(tick, last?.tick ?? tick)];
            // Drawn back over, it is drawn anew.
            last = { tick, value: valueAt(clientY) };
            way = [...way.filter((point) => point.tick < low || point.tick > high || (point.tick !== tick && (point.tick === low || point.tick === high))), last].sort((a, b) => a.tick - b.tick);
        };
        const finish = (kept: boolean) => {
            drawing.current?.cleanup();
            drawing.current = null;
            useEditingContextStore.getState().setSnapIndicatorTick(null);
            if (!way.length) return;
            if (kept) store.commitGesture();
            else store.abortGesture();
        };
        drawing.current?.cleanup();
        drawing.current = { cleanup: ownPointerGesture(event.pointerId, {
            move: (hand) => {
                if (!way.length) {
                    if (Math.hypot(hand.clientX - fromX, hand.clientY - fromY) < DRAWS_PX) return;
                    store.beginGesture('Draw a line');
                    put(fromX, fromY);
                }
                put(hand.clientX, hand.clientY);
                store.previewGesture(setAutomationRange(arrangement, lane.id!, way[0]!.tick, way.at(-1)!.tick, smooth ? fewer(way, descriptor) : way, 0).verbs);
            },
            commit: () => finish(true),
            abort: () => finish(false),
        }, 'arrangement', scrollAtEdge(event, 'x')) };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
    };
    return (
        <>
            <div className="arrangement-automation__header">
                <Select aria-label={`Parameter for ${track.name ?? track.ref} automation`} value={missing ? '' : `${lane.ref}:${lane.param}`} onChange={(event) => {
                    const selected = params.find((param) => `${param.ref}:${param.id}` === event.target.value);
                    if (!selected) return;
                    // A line that moves nothing any more is given to what is picked; else each dial has a line of its own.
                    if (missing) useArrangementStore.getState().apply({ kind: 'setAutomationLaneTarget', laneId: lane.id!, ref: selected.ref, param: selected.id });
                    else showLine(track, selected);
                }}>
                    {missing ? <option value="" disabled hidden>–</option> : null}
                    {paramGroups.map(({ group, card, those }) => <optgroup key={group} label={card || (track.name ?? track.ref)}>{those.map((param) => <option key={`${param.ref}:${param.id}`} value={`${param.ref}:${param.id}`}>{displayName(param)}</option>)}</optgroup>)}
                </Select>
                <IconButton className="arrangement-automation__close" icon={<IconClose size={12} />} label={`Hide automation for ${track.name ?? track.ref}`} hint="Put away" onClick={() => useTrackLaneViewStore.getState().showAutomationLane(track.id ?? track.ref, null)} />
                {/* A lane that is not heard says why in a word on a tinted pill, where its value would be; the rest is its hover hint. Off is seen on the line. */}
                {missing
                    ? <StatusPill status="warn" className="arrangement-automation__status" hint={HINTS.laneNoTarget}>No target</StatusPill>
                    : descriptor.status
                    ? <StatusPill status="warn" className="arrangement-automation__status" title={descriptor.status}>{descriptor.status.split(':')[0]}</StatusPill>
                    : <span className="arrangement-automation__value">{descriptor.unit === 'dB' ? sayDb(live) : descriptor.unit === 'pan' ? sayPan(live) : formatParam(descriptor, live)}</span>}
            </div>
            <div
                ref={fieldRef}
                data-lane-id={lane.id}
                role="group"
                aria-label={`${displayName(descriptor)} through the song`}
                className={`arrangement-automation__field${off ? ' is-off' : ''}`}
                onDoubleClick={(event) => {
                    if ((event.target as HTMLElement).closest('.arrangement-automation__point')) return;
                    useArrangementStore.getState().apply({ kind: 'setAutomationPoint', laneId: lane.id!, point: { tick: tickAt(event), value: valueAt(event.clientY) } });
                    useEditingContextStore.getState().setSnapIndicatorTick(null);
                }}
                onPointerDown={(event) => {
                    if (event.button !== 0 || (event.target as HTMLElement).closest('.arrangement-automation__point')) return;
                    if (!event.shiftKey) {
                        draw(event);
                        return;
                    }
                    const tick = tickAt(event);
                    setRange({ from: tick, to: tick });
                    const pointerId = event.pointerId;
                    const finish = (commit: boolean) => {
                        const current = selectionDrag.current;
                        if (!current) return;
                        current.cleanup();
                        selectionDrag.current = null;
                        useEditingContextStore.getState().setSnapIndicatorTick(null);
                        if (!commit) setRange(null);
                    };
                    selectionDrag.current = { from: tick, cleanup: ownPointerGesture(pointerId, {
                        move: (nativeEvent) => setRange({ from: tick, to: tickAt(nativeEvent) }),
                        commit: () => finish(true),
                        abort: () => finish(false),
                    }, 'arrangement', scrollAtEdge(event, 'x')) };
                    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
                }}
            >
                {path
                    ? <svg className="arrangement-automation__curve" aria-hidden="true"><path d={path} /><path className="arrangement-automation__under" d={`${path} V ${AUTOMATION_LANE_HEIGHT} H 0 Z`} /></svg>
                    : <span className="arrangement-automation__rest" aria-hidden="true" style={{ top: yFor(ownValue(descriptor, track)) }} />}
                {gripped(lane.points, pxPerTick).map((point) => <button
                    key={point.tick}
                    type="button"
                    className="arrangement-automation__point"
                    aria-label={`${descriptor.label.name} at tick ${point.tick}: ${point.value}`}
                    style={{ left: point.tick * pxPerTick, top: yFor(point.value) }}
                    onKeyDown={(event) => {
                        if (event.key === 'Delete' || event.key === 'Backspace') {
                            event.preventDefault();
                            useArrangementStore.getState().apply({ kind: 'removeAutomationPoint', laneId: lane.id!, tick: point.tick });
                        }
                    }}
                    onPointerDown={(event) => {
                        event.stopPropagation();
                        const primary = event.ctrlKey || event.metaKey;
                        const pointerId = event.pointerId;
                        const move = (nativeEvent: globalThis.PointerEvent) => {
                            const start = drag.current;
                            if (!start) return;
                            const rawDelta = Math.round((xOf(nativeEvent) - start.startX) / pxPerTick * start.scale);
                            const snappedTick = tickAt({ clientX: fieldRef.current!.getBoundingClientRect().left + (start.point.tick + rawDelta) * pxPerTick });
                            const result = moveAutomationPoints(start.arrangement, lane.id!, [start.point.tick], snappedTick - start.point.tick, pulled(start.point.value, (start.startY - nativeEvent.clientY) * start.scale) - start.point.value, start.push);
                            useArrangementStore.getState().previewGesture(result.verbs);
                        };
                        const finish = (commit: boolean) => {
                            const current = drag.current;
                            if (!current) return;
                            current.cleanup();
                            drag.current = null;
                            useEditingContextStore.getState().setSnapIndicatorTick(null);
                            if (commit) useArrangementStore.getState().commitGesture();
                            else useArrangementStore.getState().abortGesture();
                        };
                        drag.current = { arrangement, startX: xOf(event), startY: event.clientY, point, push: primary && event.shiftKey, scale: primary ? event.shiftKey ? 0.01 : 0.1 : 1, cleanup: ownPointerGesture(pointerId, { move, commit: () => finish(true), abort: () => finish(false) }, 'arrangement', scrollAtEdge(event, 'x')) };
                        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
                        useArrangementStore.getState().beginGesture('Move automation point');
                    }}
                />)}
                {range && <button
                    type="button"
                    className="arrangement-automation__range"
                    aria-label={`Automation range ${Math.min(range.from, range.to)} to ${Math.max(range.from, range.to)}`}
                    style={{ left: Math.min(range.from, range.to) * pxPerTick, width: Math.max(2, Math.abs(range.to - range.from) * pxPerTick) }}
                    onPointerDown={(event) => {
                        event.stopPropagation();
                        const from = Math.min(range.from, range.to);
                        const to = Math.max(range.from, range.to);
                        const pointerId = event.pointerId;
                        const move = (nativeEvent: globalThis.PointerEvent) => {
                            const start = rangeDrag.current;
                            if (!start) return;
                            const points = start.points.map((point) => ({ ...point, value: pulled(point.value, start.startY - nativeEvent.clientY) }));
                            useArrangementStore.getState().previewGesture(setAutomationRange(start.arrangement, lane.id!, start.from, start.to, points, 0).verbs);
                        };
                        const finish = (commit: boolean) => {
                            const current = rangeDrag.current;
                            if (!current) return;
                            current.cleanup();
                            rangeDrag.current = null;
                            useEditingContextStore.getState().setSnapIndicatorTick(null);
                            if (commit) useArrangementStore.getState().commitGesture();
                            else useArrangementStore.getState().abortGesture();
                        };
                        rangeDrag.current = { arrangement, startY: event.clientY, points: lane.points.filter((point) => point.tick >= from && point.tick <= to), from, to, cleanup: ownPointerGesture(pointerId, { move, commit: () => finish(true), abort: () => finish(false) }) };
                        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
                        useArrangementStore.getState().beginGesture('Adjust automation range');
                    }}
                />}
            </div>
        </>
    );
}

/** To the right of whatever is on the screen. */
const FAR_PX = 1e6;

/** The `ref` of a lane's stand-in parameter when the patch has nothing it names. */
const MISSING = '\u0000missing';

/** A stand-in for a lane whose target the patch does not have: its own points' range, so the curve still shows. */
function missingTarget(lane: AutomationLane): AddressableParam {
    const values = lane.points.map((point) => point.value);
    const low = values.length ? Math.min(...values) : 0;
    const high = values.length ? Math.max(...values) : 1;
    const min = high > low ? low : low - 0.5;
    const max = high > low ? high : low + 0.5;
    return { ref: MISSING, id: lane.param, name: lane.ref, min, max, default: min, label: { group: '', name: lane.ref } };
}
