import { useMemo, useRef, useState, useSyncExternalStore, type PointerEvent } from 'react';
import { IconButton, IconClose, SegmentedControl, Select, StatusPill } from '@openjammer/oj-ui';
import { addressableTrackParams, descriptorForLane, evaluateAutomation, subscribeTrackParams, trackParamsRevision } from '../../song/automation';
import { moveAutomationPoints, setAutomationRange } from '../../song/ops';
import type { Arrangement, ArrangementTrack, AutomationLane, AutomationPoint } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { scrollAtEdge } from './edgeScroll';
import { ownPointerGesture } from './pointerGestureLifetime';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { timebase } from '../../song/time';
import { HINTS } from '../../hints';
import type { AddressableParam } from '../../song/automation';

export const AUTOMATION_LANE_HEIGHT = 96;
const LANE_HEIGHT = AUTOMATION_LANE_HEIGHT;

export function AutomationLaneView({ arrangement, track, lane, pxPerTick }: { arrangement: Arrangement; track: ArrangementTrack; lane: AutomationLane; pxPerTick: number }) {
    // The parameters are the patch's: read again when it is rewired.
    const revision = useSyncExternalStore(subscribeTrackParams, trackParamsRevision);
    // A lane may name a control the patch does not have (an old
    // song's node): it still shows its curve, says so on a pill, and its
    // picker offers what it can move.
    const descriptor = descriptorForLane(arrangement, lane) ?? missingTarget(lane);
    const missing = descriptor?.ref === MISSING;
    const params = useMemo(() => (revision >= 0 ? addressableTrackParams(arrangement, track) : []), [arrangement, track, revision]);
    const paramGroups = useMemo(() => [...new Set(params.map((param) => param.label.group))], [params]);
    const playheadTick = useArrangementStore((state) => state.playheadTick);
    const fieldRef = useRef<HTMLDivElement>(null);
    const drag = useRef<{ arrangement: Arrangement; startX: number; startY: number; point: AutomationPoint; push: boolean; scale: number; cleanup: () => void } | null>(null);
    const rangeDrag = useRef<{ arrangement: Arrangement; startY: number; points: AutomationPoint[]; from: number; to: number; cleanup: () => void } | null>(null);
    const selectionDrag = useRef<{ from: number; cleanup: () => void } | null>(null);
    const [range, setRange] = useState<{ from: number; to: number } | null>(null);
    if (!descriptor || !lane.id) return null;
    const span = descriptor.max - descriptor.min || 1;
    const yFor = (value: number) => 8 + (1 - (value - descriptor.min) / span) * (LANE_HEIGHT - 16);
    const xOf = (event: Pick<PointerEvent, 'clientX'>) => event.clientX - fieldRef.current!.getBoundingClientRect().left;
    const tickAt = (event: Pick<PointerEvent, 'clientX'>) => {
        const rawTick = Math.max(0, xOf(event) / pxPerTick);
        const context = useEditingContextStore.getState();
        const tb = timebase(arrangement);
        const result = snapTimeline({ rawTick, gridUnitTicks: gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, pxPerTick), anchorTicks: arrangement.tracks.flatMap((item) => item.clips.flatMap((clip) => [clip.startTick, clip.startTick + clip.lengthTick])).concat((arrangement.locations ?? []).flatMap((location) => [location.startTick, ...(location.endTick == null ? [] : [location.endTick])])), pxPerTick, mode: context.snapMode, target: context.snapTarget });
        context.setSnapIndicatorTick(result.indicatorTick);
        return Math.round(result.tick);
    };
    const valueAt = (clientY: number) => {
        const rect = fieldRef.current!.getBoundingClientRect();
        return descriptor.min + (1 - Math.max(0, Math.min(1, (clientY - rect.top - 8) / (LANE_HEIGHT - 16)))) * span;
    };
    const path = lane.points.length ? [...lane.points].sort((a, b) => a.tick - b.tick).map((point, index) => {
        const x = point.tick * pxPerTick;
        const y = yFor(point.value);
        if (index === 0) return `M ${x} ${y}`;
        return lane.interp === 'Linear' ? `L ${x} ${y}` : `H ${x} V ${y}`;
    }).join(' ') : '';
    const live = evaluateAutomation(lane.points, playheadTick, lane.interp) ?? descriptor.default;
    const off = lane.state === 'Off';
    return (
        <>
            <div className="arrangement-automation__header">
                <Select aria-label={`Parameter for ${track.name ?? track.ref} automation`} value={missing ? '' : `${lane.ref}:${lane.param}`} onChange={(event) => {
                    const selected = params.find((param) => `${param.ref}:${param.id}` === event.target.value);
                    if (selected) useArrangementStore.getState().apply({ kind: 'setAutomationLaneTarget', laneId: lane.id!, ref: selected.ref, param: selected.id });
                }}>
                    {missing ? <option value="" disabled hidden>–</option> : null}
                    {paramGroups.map((group) => <optgroup key={group} label={group}>{params.filter((param) => param.label.group === group).map((param) => <option key={`${param.ref}:${param.id}`} value={`${param.ref}:${param.id}`}>{param.label.name}</option>)}</optgroup>)}
                </Select>
                <IconButton className="arrangement-automation__close" icon={<IconClose size={12} />} label={`Hide automation for ${track.name ?? track.ref}`} hint="Put away" onClick={() => useTrackLaneViewStore.getState().showAutomationLane(track.id ?? track.ref, null)} />
                {/* A lane that is not heard says why in a word on a tinted pill, where its value would be; the rest is its hover hint. Off says so on its own switch. */}
                {missing
                    ? <StatusPill status="warn" className="arrangement-automation__status" hint={HINTS.laneNoTarget}>No target</StatusPill>
                    : descriptor.status
                    ? <StatusPill status="warn" className="arrangement-automation__status" title={descriptor.status}>{descriptor.status.split(':')[0]}</StatusPill>
                    : <span className="arrangement-automation__value">{live.toFixed(descriptor.unit === 'dB' ? 1 : 2)}{descriptor.unit === 'dB' ? ' dB' : ''}</span>}
                <SegmentedControl className="arrangement-automation__state" aria-label={`${descriptor.label.name} automation state`} value={lane.state ?? 'Play'} options={[{ value: 'Off', label: 'Off' }, { value: 'Play', label: 'Play' }]} onChange={(state) => useArrangementStore.getState().apply({ kind: 'setAutomationLaneState', laneId: lane.id!, state })} />
                <SegmentedControl className="arrangement-automation__interp" aria-label={`${descriptor.label.name} interpolation`} value={lane.interp ?? 'Discrete'} options={[{ value: 'Discrete', label: 'Step' }, { value: 'Linear', label: 'Linear' }]} onChange={(interp) => useArrangementStore.getState().apply({ kind: 'setAutomationLaneInterp', laneId: lane.id!, interp })} />
            </div>
            <div
                ref={fieldRef}
                className={`arrangement-automation__field${off ? ' is-off' : ''}`}
                onDoubleClick={(event) => {
                    if ((event.target as HTMLElement).closest('.arrangement-automation__point')) return;
                    useArrangementStore.getState().apply({ kind: 'setAutomationPoint', laneId: lane.id!, point: { tick: tickAt(event), value: valueAt(event.clientY) } });
                    useEditingContextStore.getState().setSnapIndicatorTick(null);
                }}
                onPointerDown={(event) => {
                    if (!event.shiftKey || event.button !== 0 || (event.target as HTMLElement).closest('.arrangement-automation__point')) return;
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
                <span className="arrangement-automation__default" aria-hidden="true" style={{ top: yFor(descriptor.default) }} />
                <svg className="arrangement-automation__curve" aria-hidden="true"><path d={path} /></svg>
                {lane.points.map((point) => <button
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
                            const result = moveAutomationPoints(start.arrangement, lane.id!, [start.point.tick], snappedTick - start.point.tick, (start.startY - nativeEvent.clientY) / (LANE_HEIGHT - 16) * span * start.scale, start.push);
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
                            const delta = (start.startY - nativeEvent.clientY) / (LANE_HEIGHT - 16) * span;
                            const points = start.points.map((point) => ({ ...point, value: point.value + delta }));
                            useArrangementStore.getState().previewGesture(setAutomationRange(start.arrangement, lane.id!, start.from, start.to, points).verbs);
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
