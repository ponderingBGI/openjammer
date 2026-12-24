/**
 * The tempo of a song that changes it: a thin line behind the bar numbers, high
 * where the song is fast. A song of one tempo has none. Its points come up when
 * the hand is on the ruler; one pulled level with those beside it is gone, and
 * with the last of them so is the line. Everywhere else a press is the ruler's.
 */

import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { linePoints, tempoLine } from '../../song/tempoChanges';
import type { SongTempo } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { scrollAtEdge } from './edgeScroll';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import './TempoLine.css';

type Point = ReturnType<typeof linePoints>[number];

/** Where the line is highest and lowest in the row of the bars. */
const [TOP, BOTTOM] = [12, 26];
/** So far a hand goes up for one beat a minute more. */
const PX_PER_BPM = 2;
/** Points nearer to the one before them than this show when the song is seen larger: a tempo played by hand has hundreds. */
const ROOM = 8;
/** This near to the tempo beside it, a point takes that. */
const LEVEL_BPM = 2;
const [SLOWEST, FASTEST] = [20, 300];

const say = (bpm: number) => String(Math.round(bpm * 10) / 10);

/** `points` with the one at `index` at another tempo and place. Of two at one place, a jump, both go along. */
function moved(points: readonly Point[], index: number, bpm: number, by: number): Point[] {
    const own = points[index]!;
    const goes = (tick: number) => index > 0 && tick === own.tick && tick > 0;
    const others = points.filter(({ tick }) => tick !== own.tick).map(({ tick }) => tick);
    const low = Math.max(0, ...others.filter((tick) => tick < own.tick)) + 1;
    const high = Math.min(Infinity, ...others.filter((tick) => tick > own.tick)) - 1;
    const tick = Math.max(low, Math.min(high, own.tick + by));
    return points.map((point, i) => ({ tick: goes(point.tick) ? tick : point.tick, bpm: i === index ? bpm : point.bpm }));
}

export function TempoLine({ tempos, width, pxPerTick, tickAt, sayPlace }: {
    tempos: SongTempo[] | undefined;
    width: number;
    pxPerTick: number;
    /** The place in the song under the pointer, on the grid. */
    tickAt: (event: PointerEvent, element: HTMLElement) => number;
    sayPlace: (tick: number) => string;
}) {
    /** The points while one of them is pulled: the song may have fewer by then. */
    const [pull, setPull] = useState<{ points: Point[]; index: number } | null>(null);
    const cancel = useRef<(() => void) | null>(null);
    const points = pull?.points ?? (tempos ? linePoints(tempos) : []);
    if (!points.length) return null;

    const all = points.map(({ bpm }) => bpm);
    const [low, high] = [Math.min(...all), Math.max(...all)];
    const y = (bpm: number) => (high === low ? (TOP + BOTTOM) / 2 : BOTTOM - ((bpm - low) / (high - low)) * (BOTTOM - TOP));
    const x = (tick: number) => tick * pxPerTick;
    const line = `${points.map(({ tick, bpm }, i) => `${i ? 'L' : 'M'} ${x(tick)} ${y(bpm)}`).join(' ')} H ${width}`;

    let shown = -Infinity;
    const inReach = points.map(({ tick }, index) => {
        const free = x(tick) - shown >= ROOM || (index > 0 && points[index - 1]!.tick === tick && shown === x(tick));
        if (free) shown = x(tick);
        return free;
    });

    /** A tempo in whole beats, or the one of a point beside it. */
    const near = (index: number, bpm: number) => {
        const beside = [points[index - 1], points[index + 1]].flatMap((point) => (point && Math.abs(point.bpm - bpm) < LEVEL_BPM ? [point.bpm] : []));
        return beside[0] ?? Math.max(SLOWEST, Math.min(FASTEST, Math.round(bpm)));
    };

    const press = (event: ReactPointerEvent<HTMLButtonElement>, index: number) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        const store = useArrangementStore.getState();
        const element = event.currentTarget;
        const from = points;
        const own = from[index]!;
        const [downX, downY, downTick] = [event.clientX, event.clientY, tickAt(event.nativeEvent, element)];
        let active = false;
        const end = (kept: boolean) => {
            cleanup();
            cancel.current = null;
            useEditingContextStore.getState().setSnapIndicatorTick(null);
            setPull(null);
            if (!active) return;
            if (kept) store.commitGesture();
            else store.abortGesture();
        };
        cancel.current?.();
        const cleanup = ownPointerGesture(event.pointerId, {
            move(hand) {
                if (!active) {
                    if (Math.hypot(hand.clientX - downX, hand.clientY - downY) < POINTER_DRAG_THRESHOLD_PX) return;
                    active = true;
                    store.beginGesture('Change the tempo');
                }
                const bpm = Math.abs(hand.clientY - downY) < POINTER_DRAG_THRESHOLD_PX ? own.bpm : near(index, own.bpm + (downY - hand.clientY) / PX_PER_BPM);
                const next = moved(from, index, bpm, Math.abs(hand.clientX - downX) < POINTER_DRAG_THRESHOLD_PX ? 0 : tickAt(hand, element) - downTick);
                setPull({ points: next, index });
                store.previewGesture({ kind: 'setTempos', tempos: tempoLine(next) });
            },
            commit: () => end(true),
            abort: () => end(false),
        }, 'arrangement', scrollAtEdge(event, 'x', () => active));
        cancel.current = () => end(false);
        try { element.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
    };

    const key = (event: KeyboardEvent, index: number) => {
        const own = points[index]!;
        const set = (next: Point[]) => {
            event.preventDefault();
            event.stopPropagation();
            useArrangementStore.getState().apply({ kind: 'setTempos', tempos: tempoLine(next) });
        };
        if (event.key === 'ArrowUp' || event.key === 'ArrowDown') set(moved(points, index, Math.max(SLOWEST, Math.min(FASTEST, own.bpm + (event.key === 'ArrowUp' ? 1 : -1))), 0));
        else if (event.key === 'Delete' || event.key === 'Backspace') set(points.filter((_, i) => i !== index));
    };

    return (
        <div className="arrangement-tempo">
            <svg className="arrangement-tempo__line" aria-hidden="true"><path d={line} /></svg>
            {points.map(({ tick, bpm }, index) => (inReach[index] || pull?.index === index) && <button
                key={index}
                type="button"
                className={`arrangement-tempo__point${pull?.index === index ? ' is-pulled' : ''}`}
                aria-label={`Tempo ${say(bpm)} at ${sayPlace(tick)}`}
                style={{ left: x(tick), top: y(bpm) }}
                onPointerDown={(event) => press(event, index)}
                onDoubleClick={(event) => event.stopPropagation()}
                onKeyDown={(event) => key(event, index)}
            ><span className="arrangement-tempo__bpm">{say(bpm)}</span></button>)}
        </div>
    );
}
