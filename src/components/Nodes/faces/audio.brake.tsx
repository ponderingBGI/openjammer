/** The card of `audio.brake`: held down, the sound slows to a stop. Drawn as a wave that gets slower and stands. */

import { HoldPad } from '../HoldPad';
import type { FaceProps } from './index';

const [LONG, TURNS] = [212, 7];
/** The tape has lost all its speed at the end: how far it got goes with 2x - x². */
const PICTURE = Array.from({ length: LONG + 1 }, (_, x) => {
    const along = x / LONG;
    return `${x ? 'L' : 'M'}${x + 4} ${(30 - 22 * (1 - along ** 4) * Math.sin(2 * Math.PI * TURNS * (2 * along - along ** 2))).toFixed(1)}`;
}).join('');

export default function BrakeFace({ node }: FaceProps) {
    return <div data-core-live-panel="audio.brake"><HoldPad node={node} name="Hold to stop the tape" picture={PICTURE} /></div>;
}
