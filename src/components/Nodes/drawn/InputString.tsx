/**
 * What comes in through a sound input, as a string that the sound itself
 * moves: its wave, as wide as it is loud, and red where it is too loud to
 * keep its shape. While nothing is open it hangs still, and a pluck opens it.
 */

import { useEffect, useMemo, useRef } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { readCable } from '../../../core/cableFeed';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { HINTS } from '../../../hints';
import { Spring, prefersReducedMotion } from '../../../motion/spring';
import { AT_REST, HEIGHT, SWING, WIDTH, stringPath } from './string';
import './InputString.css';

/** Up to here a sound keeps its shape. */
const CLIPS = 0.99;

export function InputString({ from, name, open, busy, onOpen }: {
    /** The output that says what is heard. */
    from: string;
    name: string;
    open: boolean;
    busy: boolean;
    onOpen: () => void;
}) {
    const hub = useCoreRuntime((state) => state.hub);
    const line = useRef<SVGPathElement>(null);
    const wave = useRef<readonly number[]>([]);
    const [swing, pluck] = useMemo(() => {
        const both: [Spring, Spring] = [new Spring(0, { response: 0.09, rest: 0.05 }), new Spring(0, { response: 0.07, damping: 0.09, rest: 0.05 })];
        const draw = () => line.current?.setAttribute('d', stringPath(wave.current, both[0].value, both[1].value));
        for (const spring of both) spring.drawnBy(draw);
        return both;
    }, []);
    useEffect(() => () => { swing.stop(); pluck.stop(); }, [swing, pluck]);
    useEffect(() => hub?.subscribe(from, (said) => {
        const heard = said === undefined ? null : readCable({ flow: 'stream', type: 'audio' }, said);
        const peak = heard?.carries === 'sound' ? heard.peak : 0;
        if (heard?.carries === 'sound' && heard.wave.length) wave.current = heard.wave;
        line.current?.classList.toggle('is-over', peak > CLIPS);
        // As the ear hears it: half as loud is not half as wide.
        swing.to(SWING * Math.min(1, peak) ** 0.5);
    }), [hub, from, swing]);

    const string = <svg viewBox={`0 0 ${WIDTH} ${HEIGHT}`} aria-hidden="true"><path ref={line} d={AT_REST} /></svg>;
    if (open) return <div className="input-string is-open" role="img" aria-label={`What ${name} hears`}>{string}</div>;
    return <Hint {...HINTS.inputOpen}>
        <button
            type="button"
            className="input-string"
            aria-label={`Listen with ${name}`}
            disabled={busy}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={(event) => {
                event.stopPropagation();
                if (!prefersReducedMotion()) {
                    pluck.jump(SWING * 0.8);
                    pluck.to(0);
                }
                onOpen();
            }}
        >{string}</button>
    </Hint>;
}
