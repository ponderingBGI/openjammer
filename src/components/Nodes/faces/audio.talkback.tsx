/**
 * The card of `audio.talkback`: held down, what is said goes to the assistant.
 * Drawn as a word somebody says. Below it the button of a call, which lasts
 * until it is pressed again.
 */

import { useContext } from 'react';
import { Button } from '@openjammer/oj-ui';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreValue } from '../../../core/useCoreValue';
import { HoldPad } from '../HoldPad';
import { SocketContext } from '../sockets';
import { TakesPad } from '../TakesPad';
import type { FaceProps } from './index';

/** How loud a word is, from its first letter to its last. */
const WORD = [3, 7, 14, 21, 24, 17, 9, 12, 20, 23, 15, 10, 17, 19, 12, 7, 10, 13, 8, 4, 2];
const PICTURE = WORD.map((high, i) => `M${20 + i * 9} ${30 - high}V${30 + high}`).join('');

export default function TalkbackFace({ node }: FaceProps) {
    const session = useCoreRuntime((state) => state.binding?.session);
    const calling = Number(useCoreValue(`${node.id}.calling`) ?? 0) > 0;
    const socketOf = useContext(SocketContext);
    return <div data-core-live-panel="audio.talkback">
        <HoldPad node={node} name="Hold to talk to the assistant" picture={PICTURE} />
        <div className="core-face__triggers" onMouseDown={(event) => event.stopPropagation()}>
            <span className="core-face__press">{socketOf('call')}<TakesPad node={node.id} port="call"><Button
                variant="secondary"
                className="core-face__trigger"
                aria-label={`${node.id}: ${calling ? 'end the call' : 'call the assistant'}`}
                aria-pressed={calling}
                onClick={(event) => {
                    if (event.detail) event.currentTarget.blur();
                    void session?.fire(`${node.id}.call`);
                }}
            >{calling ? 'End call' : 'Call'}</Button></TakesPad></span>
        </div>
    </div>;
}
