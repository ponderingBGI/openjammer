/**
 * How far the pitch strip, or the mod strip, is pushed while the notes play:
 * one line under them, drawn by hand as a player pushes the strip. Alt keeps
 * the stroke straight, the eraser lets go of the strip, a double click takes
 * the line away. A bend holds on each semitone; Ctrl is free of that.
 */

import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { roundAt, roundsOf, tickInSource } from '../../song/rounds';
import { stripAt, written, type Strip } from '../../song/strips';
import type { ArrangementClip, AutomationPoint, MidiSource } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { dragEdit } from './dragEdit';

/** What the line keeps from the edge, so that all of it is seen. */
const EDGE = 4;
/** This near to a semitone a bend is on it. */
const HOLDS = 0.09;

interface BendStripProps {
    strip: Strip;
    clip: ArrangementClip;
    source: MidiSource;
    pxPerTick: number;
    height: number;
    visibleStartTick: number;
    visibleEndTick: number;
}

export function BendStrip({ strip, clip, source, pxPerTick, height, visibleStartTick, visibleEndTick }: BendStripProps) {
    const ref = useRef<HTMLDivElement>(null);
    const line = source[strip] ?? [];
    const least = strip === 'bend' ? -1 : 0;
    const tall = Math.max(1, height - 2 * EDGE);
    const yOf = (value: number) => EDGE + (1 - value) / (1 - least) * tall;
    const xOf = (tick: number) => (tick - clip.startTick) * pxPerTick;
    const shown = roundsOf(clip).filter((round) => round.to > visibleStartTick && round.from < visibleEndTick);

    const draw = (event: ReactPointerEvent) => {
        if (event.button !== 0 || clip.locked) return;
        event.stopPropagation();
        const box = ref.current!.getBoundingClientRect();
        const { tool } = useEditingContextStore.getState().viewports.arrangement;
        // A stroke is for one time the clip plays its notes, as a note is.
        const round = roundAt(clip, clip.startTick + (event.clientX - box.left) / pxPerTick);
        const start = tickInSource(clip, round.from);
        const at = (hand: Pick<PointerEvent, 'clientX' | 'clientY' | 'ctrlKey' | 'metaKey'>): AutomationPoint => {
            const tick = Math.max(round.from, Math.min(round.to, clip.startTick + (hand.clientX - box.left) / pxPerTick));
            const value = Math.max(least, Math.min(1, 1 - (hand.clientY - box.top - EDGE) / tall * (1 - least)));
            const step = strip === 'bend' ? Math.round(value * 2) / 2 : Math.round(value);
            const holds = !(hand.ctrlKey || hand.metaKey) && Math.abs(value - step) < HOLDS;
            return { tick: Math.round(start + tick - round.from), value: tool === 'erase' ? 0 : holds ? step : value };
        };
        const first = at(event);
        let way = [first];
        let last = first;
        dragEdit(event, {
            label: strip === 'bend' ? 'Draw a bend' : 'Draw vibrato',
            edit: (hand) => {
                const now = at(hand);
                const from = hand.altKey ? first : last;
                const kept = hand.altKey ? [] : way.filter(({ tick }) => tick < Math.min(from.tick, now.tick) || tick > Math.max(from.tick, now.tick));
                way = [...kept, ...(from.tick === now.tick ? [now] : [from, now])].sort((a, b) => a.tick - b.tick);
                last = now;
                const [begins, ends] = [way[0]!.tick, way.at(-1)!.tick];
                if (begins === ends) return [];
                return [{ kind: 'setSourceStrip', sourceId: source.id, strip, points: written({ [strip]: line }, { [strip]: way }, [{ from: begins, to: ends, at: begins }])[strip] }];
            },
        });
    };
    const clear = () => { if (line.length && !clip.locked) useArrangementStore.getState().apply([{ kind: 'setSourceStrip', sourceId: source.id, strip }]); };

    return (
        <div ref={ref} className="piano-roll__velocity piano-roll__strip" data-strip={strip} style={{ height }} aria-hidden="true" onPointerDown={draw} onDoubleClick={(event) => { event.stopPropagation(); clear(); }}>
            <svg width="100%" height="100%">
                {(strip === 'bend' ? [-1, -0.5, 0, 0.5, 1] : [0]).map((value) => <line key={value} className={value ? undefined : 'is-rest'} x1="0" x2="100%" y1={yOf(value)} y2={yOf(value)} />)}
                {line.length > 0 && shown.map(({ origin, from, to }) => {
                    const shift = origin - (clip.sourceStart ?? 0);
                    const [begins, ends] = [Math.max(from, visibleStartTick), Math.min(to, visibleEndTick)];
                    const inside = line.filter(({ tick }) => tick + shift > begins && tick + shift < ends);
                    const points = [{ tick: begins - shift, value: stripAt(line, begins - shift) }, ...inside, { tick: ends - shift, value: stripAt(line, ends - shift) }];
                    return <polyline key={origin} points={points.map(({ tick, value }) => `${xOf(tick + shift).toFixed(1)},${yOf(value).toFixed(1)}`).join(' ')} />;
                })}
            </svg>
        </div>
    );
}
