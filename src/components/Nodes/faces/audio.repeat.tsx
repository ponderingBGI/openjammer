/** The card of `audio.repeat`: held down, the last piece of the sound goes round. Drawn as one piece, five times. */

import { HoldPad } from '../HoldPad';
import type { FaceProps } from './index';

/** Lines of one hit that dies away. */
const HIT = [22, 14, 8, 4];
const PICTURE = Array.from({ length: 5 }, (_, piece) => HIT.map((high, i) => `M${12 + piece * 44 + i * 9} ${30 - high}V${30 + high}`).join('')).join('');

export default function RepeatFace({ node }: FaceProps) {
    return <div data-core-live-panel="audio.repeat"><HoldPad node={node} name="Hold to repeat" picture={PICTURE} /></div>;
}
