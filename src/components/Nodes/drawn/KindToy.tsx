/** A kind as a small picture (`toys.ts`), that comes alive while it is `lively`. */

import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { Kind } from '../../../core/protocol';
import { everyFrame, prefersReducedMotion } from '../../../motion/spring';
import { toyOf, type Shape } from './toys';
import './KindToy.css';

/** Seconds until it is alive, and until it is still again. */
const WAKES = 0.12;

export function KindToy({ kind, lively = false }: { kind: Kind | undefined; lively?: boolean }) {
    const toy = useMemo(() => toyOf(kind), [kind]);
    const ref = useRef<SVGSVGElement>(null);
    const now = useRef({ time: 0, alive: 0 });
    useLayoutEffect(() => draw(ref.current, toy.shapes(0, 0)), [toy]);
    useEffect(() => {
        const at = now.current;
        if (prefersReducedMotion() || (!lively && !at.alive)) return;
        return everyFrame((seconds) => {
            const passed = Math.min(0.064, Math.max(0, seconds));
            at.time = at.alive ? at.time + passed : 0;
            at.alive += ((lively ? 1 : 0) - at.alive) * (1 - Math.exp(-passed / WAKES));
            const over = !lively && at.alive < 0.01;
            if (over) at.alive = 0;
            draw(ref.current, toy.shapes(at.time, at.alive));
            return over;
        });
    }, [toy, lively]);
    const count = useMemo(() => toy.shapes(0, 0), [toy]);
    return (
        <svg ref={ref} className={`kind-toy${toy.cut ? ' is-cut' : ''}`} viewBox={`-2 -2 ${toy.width + 4} ${toy.height + 4}`} aria-hidden="true">
            {count.map(({ make }, i) => <path key={i} className={`kind-toy__${make}`} />)}
        </svg>
    );
}

function draw(svg: SVGSVGElement | null, shapes: readonly Shape[]): void {
    shapes.forEach(({ d, lit }, i) => {
        const path = svg?.children[i] as SVGPathElement | undefined;
        path?.setAttribute('d', d);
        if (lit !== undefined) path?.style.setProperty('--lit', lit.toFixed(3));
    });
}
