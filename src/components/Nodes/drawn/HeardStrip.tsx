/**
 * What a speaker played last, as a strip that moves by with its bars. A place on
 * it takes the last bar, or two, four, eight: whichever hold it. One press and
 * they stand on the canvas as a loop; dragged, they are a sound like any other.
 * When no bars go by it is the last phrase.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { useHeard } from '../../../core/useHeard';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { coreParts } from '../../../core/coreParts';
import { carryKept } from '../../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../../core/nodeKeys';
import { everyFrame, prefersReducedMotion } from '../../../motion/spring';
import { BARS, lastOf, spanOf, stretchAt, wave, wordsOf, type Stretch } from './strip';
import './HeardStrip.css';

const WIDTH = 200;
const HEIGHT = 38;
/** How wide a column of the wave is. */
const COLUMN = 1.5;
/** The right edge is this long ago, in seconds, so that what is there is known when it comes in. */
const LAG = 0.45;

export function HeardStrip({ node }: { node: string }) {
    const heard = useHeard(node);
    const clip = useId();
    const moving = useRef<SVGGElement>(null);
    /** Where the pointer is, 0 to 1, or how many bars the keys have chosen. */
    const [near, setNear] = useState<{ at: number } | { bars: number } | null>(null);
    const [keeping, setKeeping] = useState<Stretch | null>(null);

    // Read once a render: the frames between are the transform's.
    const [now, setNow] = useState(0);
    useEffect(() => setNow(performance.now()), [heard, heard.to]);
    const base = heard.frameAt(now) - LAG * heard.rate;
    const span = spanOf(heard);
    const x = (frame: number) => WIDTH + ((frame - base) / span) * WIDTH;
    const chosen = near && (keeping ?? ('at' in near ? stretchAt(heard, base - (1 - near.at) * span) : lastOf(heard, near.bars)));
    const shown = keeping ?? chosen;

    useEffect(() => {
        const place = () => moving.current?.setAttribute('transform', `translate(${(((base + LAG * heard.rate - heard.frameAt(performance.now())) / span) * WIDTH).toFixed(2)} 0)`);
        place();
        // With less motion it goes on at each answer, twice a second.
        return prefersReducedMotion() ? undefined : everyFrame(() => { place(); return false; });
    }, [heard, base, span]);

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
    const path = wave(heard, base - 1.05 * span, heard.to, column, x, HEIGHT);
    const what = shown?.bars ? `Keep the last ${shown.bars === 1 ? 'bar' : `${shown.bars} bars`} as a loop` : 'Keep the last phrase as a loop';
    return <div
        className={`heard${shown ? ' is-near' : ''}${keeping ? ' is-keeping' : ''}`}
        role="button"
        tabIndex={0}
        aria-label={what}
        data-heard={shown ? shown.bars : ''}
        draggable={Boolean(lastOf(heard, 8))}
        onPointerMove={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setNear({ at: (event.clientX - box.left) / (box.width || 1) });
        }}
        onPointerDown={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            setNear({ at: (event.clientX - box.left) / (box.width || 1) });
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
            if (!binding || !keepSound || !chosen) return;
            event.stopPropagation();
            event.dataTransfer.setData(BLOB_DRAG_TYPE, carryKept(keepSound(binding, node, wordsOf(chosen))));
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
