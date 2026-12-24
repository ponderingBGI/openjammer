import { memo, useEffect, useReducer, useRef } from 'react';
import type { Location } from '../../song/types';
import { GRID_MIN_PX, gridTicks, type GridUnit } from '../../store/editingContextStore';
import { barsInSight, crispLineX } from '../../song/rulerMarks';
import type { Timebase } from '../../song/time';

interface GridLayerProps {
    width: number;
    height: number;
    scrollLeft: number;
    pxPerTick: number;
    timebase: Timebase;
    gridUnit: GridUnit;
    sections: Location[];
}

export const GridLayer = memo(function GridLayer(props: GridLayerProps) {
    const ref = useRef<HTMLCanvasElement>(null);
    // Its colours are read as it is painted.
    const [theme, repaint] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        window.addEventListener('openjammer:theme-change', repaint);
        return () => window.removeEventListener('openjammer:theme-change', repaint);
    }, []);
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas || props.width <= 0 || props.height <= 0) return;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.ceil(props.width * ratio);
        canvas.height = Math.ceil(props.height * ratio);
        const context = canvas.getContext('2d');
        if (!context) return;
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.clearRect(0, 0, props.width, props.height);
        const styles = getComputedStyle(canvas);
        const line = (x: number, color: string, width = 1) => {
            context.beginPath();
            context.strokeStyle = color;
            context.lineWidth = width;
            context.moveTo(crispLineX(x), 0);
            context.lineTo(crispLineX(x), props.height);
            context.stroke();
        };
        const color = (name: string) => styles.getPropertyValue(name);
        for (const { tick: from, meter, ladder, drawn } of barsInSight(props.timebase, props.scrollLeft, props.width, props.pxPerTick, props.gridUnit)) {
            const xOf = (tick: number) => (from + tick) * props.pxPerTick - props.scrollLeft;
            if (drawn) {
                context.globalAlpha = props.gridUnit === 'none' ? 0.6 : 1;
                line(xOf(0), color('--timeline-grid-bar'));
                context.globalAlpha = 1;
            }
            const { ticksPerBeat, ticksPerBar, beatsPerBar } = meter;
            if (ladder.drawBeats) for (let beat = 1; beat < beatsPerBar; beat++) line(xOf(beat * ticksPerBeat), color('--timeline-grid-beat'));
            // What a hand lands on is what is drawn: the same cell.
            const cell = gridTicks(props.gridUnit, ticksPerBeat, ticksPerBar, props.pxPerTick);
            if (cell && cell * props.pxPerTick >= GRID_MIN_PX) {
                for (let tick = cell; tick < ticksPerBar - 0.5; tick += cell) {
                    if (!ladder.drawBeats || Math.abs(tick - Math.round(tick / ticksPerBeat) * ticksPerBeat) > 0.5) line(xOf(tick), color('--timeline-grid-sub'));
                }
            }
        }
        context.setLineDash([4, 4]);
        context.globalAlpha = 0.45;
        for (const section of props.sections) line(section.startTick * props.pxPerTick - props.scrollLeft, styles.getPropertyValue('--timeline-section-marker'), 2);
        context.globalAlpha = 1;
        context.setLineDash([]);
    }, [props, theme]);
    return <canvas ref={ref} className="arrangement-grid-layer" aria-hidden="true" style={{ width: props.width, height: props.height }} />;
});
