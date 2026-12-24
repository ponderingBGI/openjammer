/**
 * The crop of an `audio.sample`: its `start` and `end` (parts of the sample's
 * length, 0 to 1) as two handles on its waveform, dragged by their edges: the
 * accent bar with its grip, the part that does not play washed back toward
 * the card.
 *
 * A drag is shown as it goes and written once, when it lets go: one edit,
 * one undo, of the edge it moved only. A focused handle moves with the arrow
 * keys (Shift for bigger steps), each press an edit. An edge a wire sets is
 * the wire's: it does not move, and its hint names the wire.
 */

import { useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { moveEdge, type Crop, type CropEdge as Edge } from '../../core/sampleCrop';
import './CoreSampleCrop.css';

export function SampleCrop({ crop, onCrop, label, driven = {} }: {
    crop: Crop;
    onCrop: (crop: Crop) => void;
    label: string;
    /** The output that sets an edge, by edge, where a wire does. */
    driven?: Partial<Record<Edge, string>>;
}) {
    const box = useRef<HTMLDivElement>(null);
    // The edge held and where it is: the other edge is always the crop's own,
    // so a change to it from elsewhere during a drag is kept.
    const [dragging, setDragging] = useState<{ edge: Edge; at: number } | null>(null);
    // The same as of the last move: a quick release comes before that move is drawn.
    const held = useRef<typeof dragging>(null);
    const hold = (next: typeof dragging) => {
        held.current = next;
        setDragging(next);
    };
    const shown = dragging ? moveEdge(crop, dragging.edge, dragging.at) : crop;

    const partAt = (clientX: number) => {
        const rect = box.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return 0;
        return (clientX - rect.left) / rect.width;
    };
    const down = (edge: Edge) => (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        if (driven[edge]) return;
        event.currentTarget.setPointerCapture?.(event.pointerId);
        hold({ edge, at: crop[edge] });
    };
    const move = (event: ReactPointerEvent<HTMLDivElement>) => {
        const edge = held.current?.edge;
        if (!edge) return;
        event.stopPropagation();
        hold({ edge, at: moveEdge(crop, edge, partAt(event.clientX))[edge] });
    };
    const up = (event: ReactPointerEvent<HTMLDivElement>) => {
        const last = held.current;
        if (!last) return;
        event.stopPropagation();
        hold(null);
        const next = moveEdge(crop, last.edge, last.at);
        if (next[last.edge] !== crop[last.edge]) onCrop(next);
    };
    const key = (edge: Edge) => (event: KeyboardEvent<HTMLDivElement>) => {
        const step = event.shiftKey ? 0.1 : 0.01;
        const by = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -step : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? step : 0;
        if (!by || driven[edge]) return;
        event.preventDefault();
        event.stopPropagation();
        const next = moveEdge(crop, edge, crop[edge] + by);
        if (next.start !== crop.start || next.end !== crop.end) onCrop(next);
    };

    const handle = (edge: Edge) => {
        const named = edge === 'start' ? HINTS.cropStart : HINTS.cropEnd;
        const from = driven[edge];
        return <Hint {...(from ? { ...HINTS.cropWired, hint: `${named.hint} ← ${from}` } : named)} describe={false}>
            <div
                role="slider"
                tabIndex={0}
                aria-label={`${label} ${edge}`}
                aria-disabled={from ? true : undefined}
                aria-valuemin={0}
                aria-valuemax={1}
                aria-valuenow={Math.round(shown[edge] * 1000) / 1000}
                aria-valuetext={`${Math.round(shown[edge] * 100)}%`}
                className={`core-crop__handle is-${edge}${dragging?.edge === edge ? ' is-dragging' : ''}${from ? ' is-wired' : ''}`}
                style={{ left: `${shown[edge] * 100}%` }}
                data-core-crop={edge}
                onPointerDown={down(edge)}
                onPointerMove={move}
                onPointerUp={up}
                onPointerCancel={up}
                onKeyDown={key(edge)}
                data-core-crop-from={from}
            />
        </Hint>;
    };

    return <div ref={box} className="core-crop" onMouseDown={(event) => event.stopPropagation()}>
        <div className="core-crop__away" style={{ left: 0, width: `${shown.start * 100}%` }} />
        <div className="core-crop__away" style={{ left: `${shown.end * 100}%`, right: 0 }} />
        <div className="core-crop__kept" style={{ left: `${shown.start * 100}%`, width: `${(shown.end - shown.start) * 100}%` }} />
        {handle('start')}
        {handle('end')}
    </div>;
}
