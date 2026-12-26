/** The card of `audio.talkback`: held down, what is said goes to the assistant. Drawn as a word somebody says. */

import { HoldPad } from '../HoldPad';
import type { FaceProps } from './index';

/** How loud a word is, from its first letter to its last. */
const WORD = [3, 7, 14, 21, 24, 17, 9, 12, 20, 23, 15, 10, 17, 19, 12, 7, 10, 13, 8, 4, 2];
const PICTURE = WORD.map((high, i) => `M${20 + i * 9} ${30 - high}V${30 + high}`).join('');

export default function TalkbackFace({ node }: FaceProps) {
    return <div data-core-live-panel="audio.talkback"><HoldPad node={node} name="Hold to talk to the assistant" picture={PICTURE} /></div>;
}
