import { useEffect, useMemo, useRef } from 'react';
import type { CapturedNote } from '../../core/wire';
import { useArrangementStore } from '../../store/arrangementStore';
import { pitchRows } from './geometry';
import { registerTimelineFrameWriter } from './sharedAnimationFrame';

export function RecordGhost({
    node, startTick, endTick, pxPerTick, laneHeight, notes, pitchRange, above, below,
}: {
    node: number;
    startTick: number;
    endTick: number;
    pxPerTick: number;
    laneHeight: number;
    notes: readonly CapturedNote[];
    pitchRange: { lo: number; hi: number };
    /** What stands above and below the notes of the lane. */
    above: number;
    below?: number;
}) {
    const ref = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const paint = () => {
            const element = ref.current;
            if (element) {
                const tick = Math.min(endTick, Math.max(startTick, useArrangementStore.getState().currentTick()));
                element.style.width = `${Math.max(1, (tick - startTick) * pxPerTick)}px`;
            }
        };
        return registerTimelineFrameWriter(paint);
    }, [endTick, pxPerTick, startTick]);

    const marks = useMemo(() => notes.filter((note) => note.node === node && note.on), [node, notes]);
    const { top, row } = pitchRows(pitchRange, laneHeight - 8, { above, below });
    return (
        <div ref={ref} className="arrangement-record-ghost" style={{ left: startTick * pxPerTick, height: laneHeight - 8 }} aria-hidden="true">
            {marks.map((note, index) => (
                <span key={`${note.tick}:${note.note}:${index}`} style={{
                    left: Math.max(0, (note.tick - startTick) * pxPerTick),
                    top: top + (pitchRange.hi - note.note) * row + (row - 3) / 2,
                }} />
            ))}
        </div>
    );
}
