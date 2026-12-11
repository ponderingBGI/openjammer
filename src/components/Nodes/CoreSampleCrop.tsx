/**
 * The crop of an `audio.sample`: its `start` and `end` (parts of the sample's
 * length, 0 to 1) as two handles on its waveform, dragged by their edges as
 * the old clip editor's were (`Clips/WaveformEditorModal`): the accent bar
 * with its grip, the part that does not play washed back toward the card.
 *
 * A drag is shown as it goes and written once, when it lets go: one edit,
 * one undo. A focused handle moves with the arrow keys (Shift for bigger
 * steps), each press an edit.
 */

import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { moveEdge, type Crop, type CropEdge as Edge } from '../../core/sampleCrop';
import './CoreSampleCrop.css';

export function SampleCrop({ crop, onCrop, label }: { crop: Crop; onCrop: (crop: Crop) => void; label: string }) {
    const box = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState<{ edge: Edge; crop: Crop } | null>(null);
    const shown = dragging?.crop ?? crop;

    const partAt = (clientX: number) => {
        const rect = box.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return 0;
        return (clientX - rect.left) / rect.width;
    };
    const down = (edge: Edge) => (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        setDragging({ edge, crop });
    };
    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!dragging) return;
        event.stopPropagation();
        setDragging({ edge: dragging.edge, crop: moveEdge(dragging.crop, dragging.edge, partAt(event.clientX)) });
    };
    const up = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (!dragging) return;
        event.stopPropagation();
        const done = dragging.crop;
        setDragging(null);
        if (done.start !== crop.start || done.end !== crop.end) onCrop(done);
    };
    const key = (edge: Edge) => (event: KeyboardEvent<HTMLDivElement>) => {
        const step = event.shiftKey ? 0.1 : 0.01;
        const by = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -step : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? step : 0;
        if (!by) return;
        event.preventDefault();
        event.stopPropagation();
        const next = moveEdge(crop, edge, crop[edge] + by);
        if (next.start !== crop.start || next.end !== crop.end) onCrop(next);
    };

    const handle = (edge: Edge) => (
        <Hint {...(edge === 'start' ? HINTS.cropStart : HINTS.cropEnd)} describe={false}>
            <div
                role="slider"
                tabIndex={0}
                aria-label={`${label} ${edge}`}
                aria-valuemin={0}
                aria-valuemax={1}
                aria-valuenow={Math.round(shown[edge] * 1000) / 1000}
                aria-valuetext={`${Math.round(shown[edge] * 100)}%`}
                className={`core-crop__handle is-${edge}${dragging?.edge === edge ? ' is-dragging' : ''}`}
                style={{ left: `${shown[edge] * 100}%` }}
                data-core-crop={edge}
                onPointerDown={down(edge)}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onKeyDown={key(edge)}
            />
        </Hint>
    );

    return <div ref={box} className="core-crop" onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-crop__away" style={{ left: 0, width: `${shown.start * 100}%` }} />
        <div className="core-crop__away" style={{ left: `${shown.end * 100}%`, right: 0 }} />
        <div className="core-crop__kept" style={{ left: `${shown.start * 100}%`, width: `${(shown.end - shown.start) * 100}%` }} />
        {handle('start')}
        {handle('end')}
    </div>;
}
