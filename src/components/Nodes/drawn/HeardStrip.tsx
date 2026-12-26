/**
 * What a speaker played last, as a strip that moves by with its bars. A place on
 * it takes the last bar, or two, four, eight: whichever hold it. One press and
 * they stand on the canvas as a loop; dragged, they are a sound like any other.
 * When no bars go by it is the last phrase. A speaker that has played nothing yet
 * has no strip on its card at rest.
 */

import { useContext, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { NodeFold } from '@openjammer/oj-ui';
import { useHeard } from '../../../core/useHeard';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { SightContext, whileSeen } from '../../../core/inSight';
import { coreParts } from '../../../core/coreParts';
import type { Heard } from '../../../core/heard';
import { carryKept } from '../../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../../core/nodeKeys';
import { everyLiveInCard } from '../../../motion/live';
import { prefersReducedMotion } from '../../../motion/spring';
import { useCanvasStore } from '../../../store/canvasStore';
import { useSocket } from '../sockets';
import { BARS, lastOf, spanOf, stretchAt, wave, wordsOf, type Stretch } from './strip';
import './HeardStrip.css';

const WIDTH = 200;
const HEIGHT = 38;
/** How wide a column of the wave is. */
const COLUMN = 1.5;
/** The right edge is this long ago, in seconds, so that what is there is known when it comes in. */
const LAG = 0.45;

/** How far along the strip a hand is, 0 to 1. */
function placeOf(event: PointerEvent<HTMLElement>): number {
    const box = event.currentTarget.getBoundingClientRect();
    return (event.clientX - box.left) / (box.width || 1);
}

/** The strip on the card of a speaker, behind the socket that keeps from it. */
export function SpeakerHeard({ node }: { node: string }) {
    const heard = useHeard(node);
    const socket = useSocket('keep');
    return <NodeFold shown={heard.sounded}>
        <div className="speaker-heard" onMouseDown={(event) => event.stopPropagation()}>{socket}<HeardStrip node={node} heard={heard} /></div>
    </NodeFold>;
}

function HeardStrip({ node, heard }: { node: string; heard: Heard }) {
    const clip = useId();
    const sight = useContext(SightContext);
    const moving = useRef<SVGGElement>(null);
    /** Where the pointer is, 0 to 1, or how many bars the keys have chosen. */
    const [near, setNear] = useState<{ at: number } | { bars: number } | null>(null);
    const [keeping, setKeeping] = useState<Stretch | null>(null);
    /** What the hand pressed on, for a drag. */
    const held = useRef<Stretch | null>(null);

    // Read once a render: the frames between are the transform's.
    const [now, setNow] = useState(0);
    useEffect(() => setNow(performance.now()), [heard, heard.to]);
    const base = heard.frameAt(now) - LAG * heard.rate;
    const span = spanOf(heard);
    /** Nothing in it to see move. */
    const silent = !heard.inBars && heard.peak(base - 1.05 * span, heard.to) === 0;
    const x = (frame: number) => WIDTH + ((frame - base) / span) * WIDTH;
    const stretchFrom = (at: number) => stretchAt(heard, base - (1 - at) * span);
    const chosen = near && (keeping ?? ('at' in near ? stretchFrom(near.at) : lastOf(heard, near.bars)));
    const shown = keeping ?? chosen;

    useEffect(() => {
        const place = () => moving.current?.setAttribute('transform', `translate(${(((base + LAG * heard.rate - heard.frameAt(performance.now())) / span) * WIDTH).toFixed(2)} 0)`);
        place();
        // With less motion it goes on at each answer, twice a second. A silent one looks the same wherever it is.
        if (prefersReducedMotion() || silent) return undefined;
        return whileSeen(sight, () => everyLiveInCard(() => {
            place();
            // It moves by slowly: the next time is when it is half a pixel further.
            return (500 * span) / (heard.rate * WIDTH * useCanvasStore.getState().zoom);
        }));
    }, [heard, base, span, silent, sight]);

    const keep = () => {
        const binding = useCoreRuntime.getState().binding;
        const keepLoop = coreParts()?.keepLoop;
        if (!binding || !keepLoop || !chosen || keeping) return;
        setKeeping(chosen);
        void keepLoop(binding, node, chosen.bars).finally(() => setKeeping(null));
    };
    const keys = (event: KeyboardEvent) => {
        const bars = near && 'bars' in near ? near.bars : 4;
        const at = BARS.indexOf(bars as 4);
        if (event.key === 'ArrowLeft') setNear({ bars: BARS[Math.min(3, at + 1)]! });
        else if (event.key === 'ArrowRight') setNear({ bars: BARS[Math.max(0, at - 1)]! });
        else if (event.key === 'Enter' || event.key === ' ') keep();
        else return;
        event.preventDefault();
        event.stopPropagation();
    };
    const column = (COLUMN / WIDTH) * span;
    const path = silent ? `M0 ${HEIGHT / 2 - 0.5}H${2 * WIDTH}V${HEIGHT / 2 + 0.5}H0Z` : wave(heard, base - 1.05 * span, heard.to, column, x, HEIGHT);
    const what = shown?.bars ? `Keep the last ${shown.bars === 1 ? 'bar' : `${shown.bars} bars`} as a loop` : 'Keep the last phrase as a loop';
    return <div
        className={`heard${shown ? ' is-near' : ''}${keeping ? ' is-keeping' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={what}
        data-heard={shown ? shown.bars : ''}
        draggable={Boolean(lastOf(heard, 8))}
        onPointerMove={(event) => setNear({ at: placeOf(event) })}
        onPointerDown={(event) => {
            const at = placeOf(event);
            setNear({ at });
            held.current = stretchFrom(at);
        }}
        onPointerLeave={() => setNear(null)}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) setNear({ bars: 4 }); }}
        onBlur={() => setNear(null)}
        onKeyDown={keys}
        onClick={(event) => { event.stopPropagation(); keep(); }}
        onDoubleClick={(event) => event.stopPropagation()}
        onDragStart={(event) => {
            const binding = useCoreRuntime.getState().binding;
            const keepSound = coreParts()?.keepSound;
            // A fast hand has left the strip by now: it took what it pressed on.
            if (!binding || !keepSound || !held.current) return;
            event.stopPropagation();
            event.dataTransfer.setData(BLOB_DRAG_TYPE, carryKept(keepSound(binding, node, wordsOf(held.current))));
            event.dataTransfer.effectAllowed = 'copy';
        }}
        onDragEnd={() => setNear(null)}
    >
        <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} preserveAspectRatio="none" aria-hidden="true">
            <g ref={moving}>
                {shown && <>
                    <clipPath id={clip}><rect x={x(shown.from)} y="0" width={x(shown.to) - x(shown.from)} height={HEIGHT} /></clipPath>
                    <rect className="heard__stretch" x={x(shown.from)} y="0" width={x(shown.to) - x(shown.from)} height={HEIGHT} rx="3" />
                </>}
                {heard.inBars && heard.lines.filter((line) => line > base - 1.05 * span).map((line) => <path key={line} className="heard__bar" d={`M${x(line).toFixed(2)} 0V${HEIGHT}`} />)}
                <path className="heard__wave" d={path} />
                {shown && <path className="heard__chosen" d={path} clipPath={`url(#${clip})`} />}
            </g>
        </svg>
    </div>;
}
