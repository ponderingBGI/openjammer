import type { GridUnit } from '../store/editingContextStore';
import { barOf, barToTick, meterAt, type MeterSpan, type Timebase } from './time';

/** Which bars get a line and a number, and whether the beats do. What lies between the beats is one cell of the grid (`gridTicks`). */
interface GridLadder {
    barStride: number;
    labelStride: number;
    drawBeats: boolean;
}

export function getGridLadder(pxPerBar: number, beatsPerBar: number, gridUnit: GridUnit): GridLadder {
    const barStride = pxPerBar >= 6 ? 1 : pxPerBar >= 3 ? 4 : 16;
    const labelStride = pxPerBar >= 34 ? 1 : pxPerBar >= 9 ? 4 : pxPerBar >= 3 ? 16 : 64;
    const drawBeats = gridUnit !== 'none' && pxPerBar / beatsPerBar >= 12;
    return { barStride, labelStride, drawBeats };
}

interface BarInSight {
    bar: number;
    tick: number;
    meter: MeterSpan;
    ladder: GridLadder;
    /** It gets a line, and a number. Where the meter changes it always does. */
    drawn: boolean;
    numbered: boolean;
}

/** The bars that lie in `width` px from `left` px on, each in its own meter. */
export function barsInSight(tb: Timebase, left: number, width: number, pxPerTick: number, gridUnit: GridUnit): BarInSight[] {
    const bars: BarInSight[] = [];
    for (let bar = barOf(tb, Math.max(0, left / pxPerTick)); ; bar++) {
        const tick = barToTick(tb, bar);
        if (bars.length && tick * pxPerTick > left + width) return bars;
        const meter = meterAt(tb, tick);
        const ladder = getGridLadder(meter.ticksPerBar * pxPerTick, meter.beatsPerBar, gridUnit);
        const changes = bar === meter.bar;
        bars.push({ bar, tick, meter, ladder, drawn: changes || (bar - 1) % ladder.barStride === 0, numbered: changes || (bar - 1) % ladder.labelStride === 0 });
    }
}

export function crispLineX(x: number): number {
    return Math.round(x) + 0.5;
}
