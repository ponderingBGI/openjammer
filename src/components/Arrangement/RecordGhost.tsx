import { useEffect, useRef } from 'react';
import type { TakenNote } from '../../song/takenNotes';
import { useArrangementStore } from '../../store/arrangementStore';
import { pitchRows } from './geometry';
import { registerTimelineFrameWriter } from './sharedAnimationFrame';

export function RecordGhost({
    startTick, endTick, pxPerTick, laneHeight, notes, pitchRange, above, below,
}: {
    startTick: number;
    endTick: number;
    pxPerTick: number;
    laneHeight: number;
    notes: readonly TakenNote[];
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

    const { top, row } = pitchRows(pitchRange, laneHeight - 8, { above, below });
    return (
        <div ref={ref} className="arrangement-record-ghost" style={{ left: startTick * pxPerTick, height: laneHeight - 8 }} aria-hidden="true">
            {notes.map((note, index) => (
                <span key={`${note.tick}:${note.pitch}:${index}`} style={{
                    left: Math.max(0, (note.tick - startTick) * pxPerTick),
                    top: top + (pitchRange.hi - note.pitch) * row + (row - 3) / 2,
                    // One that is held goes along with the playhead, where the box ends.
                    ...(note.endTick === undefined ? { right: 0 } : { width: Math.max(2, (note.endTick - note.tick) * pxPerTick) }),
                }} />
            ))}
        </div>
    );
}
