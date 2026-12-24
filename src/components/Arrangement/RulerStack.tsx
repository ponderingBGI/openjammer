import { useCallback, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import { TimeRuler, type TimeRulerMark, Hint } from '@openjammer/oj-ui';
import type { Location } from '../../song/types';
import { HINTS } from '../../hints';
import { barsInSight } from '../../song/rulerMarks';
import { shiftSong } from '../../song/editingActions';
import { barOf, type Timebase } from '../../song/time';
import { goWhilePlaying } from '../../song/goTo';
import { addMarker } from '../../song/ops';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore, gridAt, snapTimeline, type GridUnit } from '../../store/editingContextStore';
import { scrollAtEdge } from './edgeScroll';
import { ComesNext } from './ComesNext';
import { LoopRoll } from './LoopRoll';
import type { Opening } from './Seam';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import { PlayheadCap } from './PlayheadLayer';
import { rulerHeight } from './rulerHeight';
import { TempoLine } from './TempoLine';

/** So long a hand holds still on the bars before the song opens under it. */
export const HOLD_MS = 320;

interface RulerStackProps {
    fieldWidth: number;
    contentWidth: number;
    scrollLeft: number;
    /**
     * The element that actually scrolls, when there is one. The ruler's rows are
     * translated from `scrollLeft` (React state, a frame late); the playhead CAP
     * reads this ref instead, live and inside the scroll event, so it can never
     * be a frame away from its own line. Without one the cap follows `scrollLeft`.
     */
    scrollRef?: RefObject<HTMLElement | null>;
    pxPerTick: number;
    timebase: Timebase;
    gridUnit: GridUnit;
    snapOn: boolean;
    sections: Location[];
    songEnd: number;
    loop?: Location;
    punch?: Location;
    /** A drag up or down on the bars: closer or further round `pointer` (px in the field), and along by `pan` px. */
    onZoom: (pointer: number, factor: number, pan: number) => void;
    /** A double click on the bars: the whole song, and back. */
    onFit?: () => void;
    /** The loop was laid out in the song, and this is where it lies now. */
    onUnrolled?: (from: number, to: number) => void;
    /** A hand that holds still on the bars has the song open there. */
    onOpening?: (opening: Opening) => void;
    /** What stands left of the bars, above the track names. */
    corner?: ReactNode;
}

/** How wide a letter of the ruler is. */
const NUMBER_PX = 7;

/**
 * The ruler: where you are in time, and the one place that puts the playhead.
 * Press to place it, drag along to scrub, drag up or down to zoom round the
 * pointer (down is closer), double click for the whole song and back. Hold still
 * and the song opens there: pull it apart for room, or together over what is
 * in front (`Seam.tsx`). The strip
 * along its top is the loop: drag across it to loop a stretch, press the loop
 * to turn it off and on.
 */
export function RulerStack(props: RulerStackProps) {
    const cancelScrub = useRef<(() => void) | null>(null);
    /** The hand on the ruler zooms or opens: the strip of the loop under it has no say. */
    const busy = useRef(false);
    /**
     * Pointer capture retargets the synthesized double click to the capturing
     * element, so what was pressed is remembered.
     */
    const pressTarget = useRef<HTMLElement | null>(null);
    /** A name that was pulled along is let go with a click, which is no press on it. */
    const pulled = useRef(false);
    /** Where the playhead was before a double click: its two presses are not a place for it. */
    const placedFrom = useRef(0);
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [nameDraft, setNameDraft] = useState('');
    const selectedSectionIds = useEditingContextStore((state) => state.viewports.arrangement.selection.sectionIds);
    const loopEnabled = useArrangementStore((state) => state.loopEnabled);
    const punchEnabled = useArrangementStore((state) => state.punchEnabled);
    const tempos = useArrangementStore((state) => state.arrangement?.tempos);
    const height = rulerHeight(props.sections);

    const tb = props.timebase;
    const marks: TimeRulerMark[] = [];
    const meters: { tick: number; bar: number; says: string }[] = [];
    /** Where the number before ends: one that would stand on it is left out. */
    let free = -Infinity;
    for (const { bar, tick, meter, ladder, drawn, numbered } of barsInSight(tb, props.scrollLeft, props.fieldWidth, props.pxPerTick, props.gridUnit)) {
        const x = tick * props.pxPerTick;
        const changes = tb.meters.length > 1 && bar === meter.bar;
        const label = numbered && (changes || x >= free) ? String(bar) : undefined;
        if (changes) {
            // The number of the bar where the meter changes is worth more than the one before it.
            const last = marks.filter((mark) => mark.label !== undefined).at(-1);
            if (last && x < free) last.label = undefined;
            meters.push({ tick, bar, says: `${meter.beatsPerBar}/${meter.unit}` });
        }
        if (label) free = x + 6 + (label.length + (changes ? 5 : 1)) * NUMBER_PX;
        if (drawn || label) marks.push({ id: bar, x, ...(label && { label }), level: label ? 'bar' : 'beat' });
        if (ladder.drawBeats) for (let beat = 1; beat < meter.beatsPerBar; beat++) marks.push({ id: `${bar}.${beat}`, x: x + beat * meter.ticksPerBeat * props.pxPerTick, level: 'sub' });
    }

    const locationTick = (event: Pick<PointerEvent, 'clientX' | 'ctrlKey' | 'metaKey'>, element: HTMLElement) => {
        const rect = element.closest('.arrangement-ruler-viewport')!.getBoundingClientRect();
        const raw = Math.max(0, (event.clientX - rect.left + (props.scrollRef?.current?.scrollLeft ?? props.scrollLeft)) / props.pxPerTick);
        const arrangement = useArrangementStore.getState().arrangement;
        const context = useEditingContextStore.getState();
        const anchors = arrangement ? arrangement.tracks.flatMap((track) => track.clips.flatMap((clip) => [clip.startTick, clip.startTick + clip.lengthTick])).concat((arrangement.locations ?? []).flatMap((location) => [location.startTick, ...(location.endTick == null ? [] : [location.endTick])])) : [];
        const result = snapTimeline({ rawTick: raw, ...gridAt(tb, props.gridUnit, raw, props.pxPerTick, true), anchorTicks: anchors, pxPerTick: props.pxPerTick, mode: props.snapOn ? 'magnetic' : 'off', invert: event.ctrlKey || event.metaKey, target: context.snapTarget });
        context.setSnapIndicatorTick(result.indicatorTick);
        // A tick is a whole number in the song; snapping gives a fraction where it declines to snap.
        return Math.round(result.tick);
    };
    const clearGuide = () => useEditingContextStore.getState().setSnapIndicatorTick(null);

    const beginRange = (event: ReactPointerEvent, kind: 'loop' | 'punch', mode: 'create' | 'move' | 'start' | 'end', current?: Location) => {
        if (event.button !== 0) return;
        // A press on a loop that is there is the loop's. On the empty strip it
        // goes on to the ruler too, so a press that does not become a drag
        // still puts the playhead there.
        if (mode !== 'create') event.stopPropagation();
        const store = useArrangementStore.getState();
        if (!store.arrangement) return;
        const element = event.currentTarget as HTMLElement;
        const downTick = locationTick(event.nativeEvent, element);
        clearGuide();
        const range = current ?? { id: store.mintId('location'), name: kind === 'loop' ? 'Loop' : 'Punch', kind, startTick: downTick, endTick: downTick + 1 };
        const turn = (on: boolean) => (kind === 'loop' ? useArrangementStore.getState().setLoopEnabled(on) : useArrangementStore.getState().setPunchEnabled(on));
        let active = false;
        const downX = event.clientX;
        const cleanup = ownPointerGesture(event.pointerId, {
            move(nativeEvent) {
                if (busy.current) return;
                if (!active) {
                    if (Math.abs(nativeEvent.clientX - downX) < POINTER_DRAG_THRESHOLD_PX) return;
                    active = true;
                    cancelScrub.current?.();
                    store.beginGesture(`${mode} ${kind} range`);
                }
                const tick = locationTick(nativeEvent, element);
                const length = Math.max(1, (range.endTick ?? range.startTick + 1) - range.startTick);
                const startTick = mode === 'move' ? Math.max(0, tick - downTick + range.startTick) : mode === 'end' ? range.startTick : Math.min(mode === 'start' ? (range.endTick ?? range.startTick + 1) - 1 : downTick, tick);
                const endTick = mode === 'move' ? startTick + length : mode === 'start' ? range.endTick ?? range.startTick + 1 : Math.max(mode === 'end' ? tick : Math.max(downTick, tick), startTick + 1);
                store.previewGesture({ kind: kind === 'loop' ? 'setLoopRange' : 'setPunchRange', location: { ...range, startTick, endTick } });
            },
            commit(nativeEvent) {
                this.move?.(nativeEvent);
                cleanup();
                clearGuide();
                if (active) {
                    store.commitGesture();
                    // Drawn, it loops: that is what it was drawn for.
                    if (mode === 'create') turn(true);
                } else if (mode === 'move') turn(!(kind === 'loop' ? useArrangementStore.getState().loopEnabled : useArrangementStore.getState().punchEnabled));
            },
            abort() { cleanup(); clearGuide(); cancelScrub.current?.(); if (active) store.abortGesture(); },
        }, 'arrangement', scrollAtEdge(event, 'x', () => active));
        try { element.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
    };

    /**
     * One press on the bars, and the hand decides: a place for the playhead, a
     * scrub along, a zoom up and down, or, held still, the song opens there.
     */
    const press = (event: ReactPointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        const element = event.currentTarget;
        const store = useArrangementStore.getState();
        const before = store.playheadTick;
        if (event.detail < 2) placedFrom.current = before;
        const seek = (native: PointerEvent) => useArrangementStore.getState().seek(locationTick(native, element));
        const down = { x: event.clientX, y: event.clientY };
        let at = down;
        let hand: 'press' | 'scrub' | 'zoom' | 'open' = 'press';
        const field = element.getBoundingClientRect().left;
        cancelScrub.current?.();

        /** Where the song is open, and what it was before. */
        const seam = { at: 0, by: 0, song: store.arrangement, held: 0, gesture: null as number | null };
        const under = (clientX: number) => (clientX - field + (props.scrollRef?.current?.scrollLeft ?? props.scrollLeft)) / props.pxPerTick;
        const open = () => {
            if (hand !== 'press' || !seam.song?.tracks.length || store.isGestureOpen()) return;
            hand = 'open';
            seam.at = locationTick(event.nativeEvent, element);
            seam.held = under(down.x);
            clearGuide();
            busy.current = true;
            element.classList.add('is-open');
            props.onOpening?.({ at: seam.at, by: 0 });
        };
        const pull = (native: PointerEvent) => {
            const step = props.snapOn && !(native.ctrlKey || native.metaKey) ? gridAt(tb, props.gridUnit, seam.at, props.pxPerTick, true).gridUnitTicks ?? 1 : 1;
            const by = Math.max(-seam.at, Math.round((under(native.clientX) - seam.held) / step) * step);
            if (by === seam.by) return;
            seam.by = by;
            seam.gesture ??= useArrangementStore.getState().beginGesture(by < 0 ? 'Take time out' : 'Make room');
            useArrangementStore.getState().previewGesture(by ? shiftSong(seam.song!, seam.at + Math.min(0, by), by) : []);
            props.onOpening?.({ at: seam.at, by });
        };
        const letGo = (kept: boolean) => {
            const { commitGesture, abortGesture } = useArrangementStore.getState();
            if (seam.gesture !== null) {
                if (kept && seam.by) commitGesture(seam.gesture);
                else abortGesture();
            }
            props.onOpening?.({ at: seam.at, by: kept ? seam.by : 0, gone: true });
        };

        const held = setTimeout(open, HOLD_MS);
        const end = () => { clearTimeout(held); cleanup(); cancelScrub.current = null; busy.current = false; clearGuide(); element.classList.remove('is-zooming', 'is-open'); };
        const abort = () => {
            if (hand === 'scrub') useArrangementStore.getState().seek(before);
            if (hand === 'open') letGo(false);
            end();
        };
        const cleanup = ownPointerGesture(event.pointerId, {
            move(native) {
                if (hand === 'press') {
                    const [across, along] = [Math.abs(native.clientY - down.y), Math.abs(native.clientX - down.x)];
                    if (Math.max(across, along) < POINTER_DRAG_THRESHOLD_PX) return;
                    clearTimeout(held);
                    hand = across > along ? 'zoom' : 'scrub';
                    busy.current = hand === 'zoom';
                    element.classList.toggle('is-zooming', busy.current);
                }
                if (hand === 'scrub') seek(native);
                else if (hand === 'open') pull(native);
                else props.onZoom(native.clientX - field, Math.exp((native.clientY - at.y) * 0.012), native.clientX - at.x);
                at = { x: native.clientX, y: native.clientY };
            },
            commit(native) {
                if (hand === 'open') letGo(true);
                if (hand !== 'zoom' && !seam.by) seek(native);
                if (hand === 'press' || (hand === 'open' && !seam.by)) useEditingContextStore.setState({ followPlayhead: true });
                end();
            },
            abort,
        }, 'arrangement', scrollAtEdge(event, 'x', () => hand === 'scrub' || hand === 'open'));
        cancelScrub.current = abort;
        try { element.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
    };

    const pressTwice = (event: React.MouseEvent<HTMLElement>) => {
        const source = pressTarget.current ?? (event.target as HTMLElement);
        const chip = source.closest<HTMLElement>('.arrangement-section-chip');
        // Alt, because parts that fill the row leave no empty place in it.
        if (!event.altKey && chip && source.closest('.arrangement-section-chip__label')) {
            const section = props.sections.find((item) => item.id && item.id === chip.dataset.locationId);
            if (section?.id) { setRenamingId(section.id); setNameDraft(section.name); }
            return;
        }
        const store = useArrangementStore.getState();
        if (!store.isPlaying) store.seek(placedFrom.current);
        if (!source.closest('.arrangement-sections-row')) return props.onFit?.();
        if (!store.arrangement) return;
        const result = addMarker(store.arrangement, locationTick(event.nativeEvent as PointerEvent, event.currentTarget), store.mintId);
        if (result.verbs.length) store.apply(result.verbs);
        clearGuide();
    };

    const { scrollRef, scrollLeft } = props;
    const capOffsetX = useCallback(() => scrollRef?.current?.scrollLeft ?? scrollLeft, [scrollRef, scrollLeft]);

    return (
        <div className="arrangement-ruler-shell" style={{ height }}>
            <div className="arrangement-corner">{props.corner}</div>
            <div
                className="arrangement-ruler-viewport"
                onPointerDownCapture={(event) => { pressTarget.current = event.target as HTMLElement; }}
                onPointerDown={press}
                onDoubleClick={pressTwice}
            >
                {/*
                  * The playhead's cap is outside `.arrangement-ruler-content`: that
                  * box moves with React state, a frame behind the scroll. Out here
                  * it moves in the same `onScroll` call as the line below it.
                  */}
                <PlayheadCap pxPerTick={props.pxPerTick} offsetX={capOffsetX} />
                <div className="arrangement-ruler-content" style={{ width: props.contentWidth, height, transform: `translateX(${-props.scrollLeft}px)`, clipPath: `inset(0 0 0 ${props.scrollLeft}px)` }}>
                    {props.sections.length > 0 && <Hint {...HINTS.arrangementSections}><div className="arrangement-sections-row">
                        {props.sections.map((section, index) => {
                            const next = props.sections[index + 1];
                            // A section goes on to the next one; a mark is a point in time, as wide as its name.
                            const isMark = section.kind === 'mark';
                            const width = isMark ? undefined : ((section.endTick ?? next?.startTick ?? props.songEnd) - section.startTick) * props.pxPerTick;
                            const selected = section.id ? selectedSectionIds.includes(section.id) : false;
                            if (renamingId === section.id) return <input key={section.id} className="arrangement-section-chip" style={{ left: section.startTick * props.pxPerTick, width: width ?? 120 }} aria-label={`Rename ${section.name}`} autoFocus value={nameDraft} onChange={(event) => setNameDraft(event.target.value)} onBlur={() => { if (section.id && nameDraft.trim() && nameDraft.trim() !== section.name) useArrangementStore.getState().apply({ kind: 'setLocationName', locationId: section.id, name: nameDraft.trim() }); setRenamingId(null); }} onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); else if (event.key === 'Escape') setRenamingId(null); }} />;
                            return <button type="button" key={section.id ?? section.name} className={`arrangement-section-chip${isMark ? ' arrangement-section-chip--mark' : ''}${selected ? ' is-selected' : ''}`} data-location-id={section.id} data-press={isMark ? undefined : `section.${section.id}`} style={{ left: section.startTick * props.pxPerTick, width }} onPointerDown={(event) => { event.stopPropagation(); if (!section.id || event.button !== 0) return; const pointerId = event.pointerId; const element = event.currentTarget; const startX = event.clientX; let active = false; pulled.current = false; const cleanup = ownPointerGesture(pointerId, { move: (move) => { if (!active && Math.abs(move.clientX - startX) >= 4) { active = pulled.current = true; useArrangementStore.getState().beginGesture('Move marker'); } if (!active) return; const tick = locationTick(move, element); useArrangementStore.getState().previewGesture({ kind: 'moveLocation', locationId: section.id!, startTick: tick, ...(section.endTick == null ? {} : { endTick: tick + section.endTick - section.startTick }) }); }, commit: () => { cleanup(); clearGuide(); if (active) useArrangementStore.getState().commitGesture(); }, abort: () => { cleanup(); clearGuide(); if (active) useArrangementStore.getState().abortGesture(); } }, 'arrangement', scrollAtEdge(event, 'x')); try { element.setPointerCapture(pointerId); } catch { /* Window listeners own completion. */ } }} onClick={(event) => { if (!section.id) return; if (!pulled.current && !event.ctrlKey && !event.metaKey) goWhilePlaying(section.id); const context = useEditingContextStore.getState(); const ids = context.viewports.arrangement.selection.sectionIds; context.setSelection('arrangement', { sectionIds: event.ctrlKey || event.metaKey ? ids.includes(section.id) ? ids.filter((id) => id !== section.id) : [...ids, section.id] : [section.id] }); }}><ComesNext startTick={section.startTick} /><span className="arrangement-section-chip__label">{section.name}</span></button>;
                        })}
                    </div></Hint>}
                    <div className="arrangement-bars-row"><TimeRuler marks={marks} width={props.contentWidth} />{meters.map(({ tick, bar, says }) => <span key={bar} className="arrangement-meter" style={{ left: tick * props.pxPerTick + 6 + (String(bar).length + 1) * NUMBER_PX }}>{says}</span>)}</div>
                    <TempoLine tempos={tempos} width={props.contentWidth} pxPerTick={props.pxPerTick} tickAt={locationTick} sayPlace={(tick) => `bar ${barOf(tb, tick)}`} />
                    <div className="arrangement-braces-row" onPointerDown={(event) => { if (event.target === event.currentTarget) beginRange(event, event.altKey ? 'punch' : 'loop', 'create'); }}>
                        {[props.loop, props.punch].filter((location): location is Location => Boolean(location?.endTick)).map((location) => {
                            const kind = location.kind as 'loop' | 'punch';
                            const on = kind === 'loop' ? loopEnabled : punchEnabled;
                            return <div key={location.id ?? kind} className={`arrangement-${kind}-brace${on ? ' is-on' : ''}`} style={{ left: location.startTick * props.pxPerTick, width: (location.endTick! - location.startTick) * props.pxPerTick }} onPointerDown={(event) => beginRange(event, kind, 'move', location)}><button type="button" aria-label={`${location.name} start`} onPointerDown={(event) => beginRange(event, kind, 'start', location)} /><button type="button" aria-label={`${location.name} end`} onPointerDown={(event) => beginRange(event, kind, 'end', location)} /></div>;
                        })}
                        {props.loop?.endTick !== undefined && <LoopRoll loop={props.loop as Location & { endTick: number }} pxPerTick={props.pxPerTick} onOut={props.onUnrolled} />}
                    </div>
                </div>
            </div>
        </div>
    );
}
