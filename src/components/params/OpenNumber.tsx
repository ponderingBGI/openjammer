/**
 * A number with no least or no most: a dial would have to invent its ends, so
 * it is the number itself. Pull it sideways, press it to type, or use the
 * arrow keys; Shift goes finely. One pull is one undo.
 */

import { useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { ValueScrubber } from '@openjammer/oj-ui';
import type { ParamDecl } from '../../engine/manifest';
import { useGestureBracket } from '../Nodes/nodeControls';
import { formatParam } from './paramModel';

/** How far the pointer goes before a press is a pull. */
const SLOP = 3;

/** One step of a number: about a hundredth of what it holds, and never less than a hundredth. */
const stepOf = (value: number) => Math.max(0.01, 10 ** (Math.floor(Math.log10(Math.abs(value) || 1)) - 2));

export function OpenNumber({ param, label, value, driven, socket, onChange }: { param: ParamDecl; label: string; value: number; driven: boolean; socket: ReactNode; onChange: (value: number) => void }) {
    const gesture = useGestureBracket();
    const pull = useRef<{ x: number; at: number; step: number; moved: boolean } | null>(null);
    const pulled = useRef(false);
    const set = (next: number) => {
        gesture.begin();
        onChange(Number(next.toFixed(4)));
    };
    const onPointerDown = (event: PointerEvent<HTMLSpanElement>) => {
        pulled.current = false;
        if (driven || event.button !== 0 || event.target instanceof HTMLInputElement) return;
        pull.current = { x: event.clientX, at: value, step: stepOf(value), moved: false };
    };
    const onPointerMove = (event: PointerEvent<HTMLSpanElement>) => {
        const held = pull.current;
        if (!held || (!held.moved && Math.abs(event.clientX - held.x) < SLOP)) return;
        if (!held.moved) event.currentTarget.setPointerCapture(event.pointerId);
        held.moved = pulled.current = true;
        held.at += (event.clientX - held.x) * held.step * (event.shiftKey ? 0.1 : 1);
        held.x = event.clientX;
        set(held.at);
    };
    const letGo = () => {
        pull.current = null;
        gesture.end();
    };
    const onKeyDown = (event: KeyboardEvent) => {
        // Pressing it and typing in it are its own; every other key goes on, to be played or to undo.
        if (event.target instanceof HTMLInputElement || event.key === 'Enter' || event.key === ' ') event.stopPropagation();
        const by = { ArrowUp: 1, ArrowRight: 1, ArrowDown: -1, ArrowLeft: -1 }[event.key];
        if (driven || !by || event.target instanceof HTMLInputElement) return;
        event.preventDefault();
        event.stopPropagation();
        set(value + by * stepOf(value) * (event.shiftKey ? 0.1 : 1) * 10);
    };
    return <div className="param-open" onMouseDown={(event) => event.stopPropagation()}>
        {socket}
        <span className="choice__name">{label}</span>
        <span
            className="param-open__value"
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={letGo}
            onPointerCancel={letGo}
            onKeyDown={onKeyDown}
            onKeyUp={gesture.end}
            onBlur={gesture.end}
            // A pull that ends on the number is no press on it.
            onClickCapture={(event: MouseEvent) => { if (pulled.current) event.stopPropagation(); }}
        >
            <ValueScrubber value={value} display={formatParam(param, value)} editable={!driven} aria-label={`${label}: ${formatParam(param, value)}`} onCommit={(next) => { set(next); gesture.end(); }} />
        </span>
    </div>;
}
