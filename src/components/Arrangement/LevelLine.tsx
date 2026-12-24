import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { gainLabel } from './clipShape';

/** The grip and the words of a clip's line stand where the hand is: the middle of a long clip is out of sight. */
const atHand = (event: React.PointerEvent<HTMLElement>) => event.currentTarget.style.setProperty('--hand', `${Math.round(event.clientX - event.currentTarget.getBoundingClientRect().left)}px`);

/** The line across a clip that says how loud it is, and is pulled up and down. */
export function LevelLine({ gain, className = '', ...rest }: { gain: number | undefined; className?: string } & React.HTMLAttributes<HTMLSpanElement> & { [data: `data-${string}`]: unknown }) {
    return <Hint {...HINTS.clipGain} describe={false}><span className={`arrangement-clip__level ${className}`.trim()} onPointerMove={atHand} {...rest}><b>{gainLabel(gain)}</b></span></Hint>;
}
