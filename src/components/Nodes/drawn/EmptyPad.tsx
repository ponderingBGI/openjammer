/**
 * An empty place for a sound: after the pads of a sampler, and all there is on
 * a card that has no sound yet (`SoundWell.tsx`).
 *
 * It shows the wave of the last phrase that was heard, and a press takes it.
 * Held, it fills with what sounds until it is let go. Its plus opens the
 * library; where nothing was heard yet there is nothing to take, and all of it
 * is the plus.
 */

import { useEffect, useRef, type KeyboardEvent, type PointerEvent, type SyntheticEvent } from 'react';
import { everyLiveInCard } from '../../../motion/live';
import { wavePath, type Pad } from './pads';
import { HELD, type useFill } from './useFill';
import './SamplePads.css';

/** How wide a pad is that has been held for `seconds`, 0 to 1: it is never quite full. */
const filled = (seconds: number) => seconds / (seconds + 1.5);

const keep = (event: SyntheticEvent) => event.stopPropagation();
/** What Enter and Space do on a part that is focused. */
const pressed = (act: () => void) => (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) act();
};

function Plus({ x, y, size }: { x: number; y: number; size: number }) {
    return <path className="pads__plus" d={`M${x - size} ${y}H${x + size}M${x} ${y - size}V${y + size}`} />;
}

export function EmptyPad({ pad, fill: { heard, filling, press, release, take, ask }, near, over }: { pad: Pad; fill: ReturnType<typeof useFill>; near: boolean; over: boolean }) {
    const wave = useRef<SVGPathElement>(null);
    const held = filling?.until === null ? filling.since : null;
    // What is heard while it is held is drawn as it comes.
    useEffect(() => held === null ? undefined : everyLiveInCard(() => {
        const to = heard.frameAt(performance.now());
        const seconds = (to - held) / heard.rate;
        const width = 18 + (pad.width - 18) * filled(Math.max(0, seconds));
        if (seconds * 1000 > HELD) wave.current?.setAttribute('d', wavePath(heard.peaksOf(held, to, Math.max(2, Math.round(width / 3))), { ...pad, width }));
        return false;
    }), [heard, held, pad]);
    const stretch = filling?.until ? [filling.since, filling.until] as const : heard.phrase;
    const shape = held === null && stretch ? wavePath(heard.peaksOf(stretch[0], stretch[1], 48), pad) : '';
    // The finger is this pad's until it is up, wherever it slides: what is played live is not lost to a hand that moves.
    const down = (event: PointerEvent<SVGGElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        press(event.pointerId);
    };
    const up = (event: PointerEvent<SVGGElement>) => release(event.pointerId, event.type === 'pointerup');
    const said = heard.phrase ? 'Keep what was just heard on this pad' : 'Choose a sound for this pad';
    const corner = [pad.x + pad.width - 16, pad.y + 16] as const;
    return <>
        <g
            data-empty-pad={held !== null ? 'held' : filling ? 'filling' : ''}
            role="button"
            tabIndex={0}
            aria-label={said}
            className={`pads__pad is-empty${near ? ' is-near' : ''}${over ? ' is-drop-target' : ''}${held !== null ? ' is-held' : filling ? ' is-filling' : ''}`}
            onPointerDown={down}
            onPointerUp={up}
            onPointerCancel={up}
            onLostPointerCapture={up}
            onMouseDown={keep}
            // A screen reader presses it without a pointer.
            onClick={(event) => { event.stopPropagation(); if (!event.detail) take(); }}
            onDoubleClick={keep}
            onKeyDown={pressed(take)}
        >
            <rect className="pads__face" x={pad.x + 0.75} y={pad.y + 0.75} width={pad.width - 1.5} height={pad.height - 1.5} rx="9" />
            <path ref={wave} className="pads__wave" d={shape} />
            {!heard.phrase && !filling && <Plus x={pad.x + pad.width / 2} y={pad.y + pad.height / 2} size={9} />}
        </g>
        {heard.phrase && !filling && <g
            role="button"
            tabIndex={0}
            aria-label="Choose a sound for this pad"
            className="pads__choose"
            onPointerDown={keep}
            onMouseDown={keep}
            onClick={(event) => { event.stopPropagation(); ask(); }}
            onDoubleClick={keep}
            onKeyDown={pressed(ask)}
        >
            <circle cx={corner[0]} cy={corner[1]} r="12" />
            <Plus x={corner[0]} y={corner[1]} size={5} />
        </g>}
    </>;
}
