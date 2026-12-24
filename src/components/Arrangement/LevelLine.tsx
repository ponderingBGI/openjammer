import { useState } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import type { ArrangementClip } from '../../song/types';
import { gainHeight, gainLabel, levelAt, levelPath } from './clipShape';

/** How far along `event`'s element the hand is. */
const along = (event: React.PointerEvent<HTMLElement>) => Math.round(event.clientX - event.currentTarget.getBoundingClientRect().left);
/** The grip and the words of a clip's line stand where the hand is: the middle of a long clip is out of sight. */
const atHand = (event: React.PointerEvent<HTMLElement>) => event.currentTarget.style.setProperty('--hand', `${along(event)}px`);

/** The line across a clip that says how loud it is, and is pulled up and down. */
export function LevelLine({ gain, className = '', ...rest }: { gain: number | undefined; className?: string } & React.HTMLAttributes<HTMLSpanElement> & { [data: `data-${string}`]: unknown }) {
    return <Hint {...HINTS.clipGain} describe={false}><span className={`arrangement-clip__level ${className}`.trim()} onPointerMove={atHand} {...rest}><b>{gainLabel(gain)}</b></span></Hint>;
}

/** The same where it has points: it bends, and says how loud the clip is under the hand. */
export function LevelCurve({ clip, top, height, pxPerTick }: { clip: ArrangementClip; top: number; height: number; pxPerTick: number }) {
    const [x, setX] = useState(0);
    const gain = levelAt(clip, x / pxPerTick);
    const path = levelPath(clip, height, pxPerTick);
    return (
        <Hint {...HINTS.clipGain} describe={false}>
            <span className="arrangement-clip__level is-bent" style={{ top, height, '--hand': `${x}px`, '--level': `${height * (1 - gainHeight(gain))}px` } as React.CSSProperties} onPointerMove={(event) => setX(along(event))}>
                <svg aria-hidden="true"><path d={path} /><path className="arrangement-clip__level-hold" d={path} /></svg>
                <b>{gainLabel(gain)}</b>
            </span>
        </Hint>
    );
}
