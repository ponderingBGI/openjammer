/**
 * The card of `audio.talkback`, the assistant in the patch: the same string as
 * at the pebble, moved by whoever speaks, and pressed to talk or to be muted. A pad
 * can be put on it.
 */

import { useContext } from 'react';
import { useCoreRuntime } from '../../../core/coreRuntime';
import { useCoreValue } from '../../../core/useCoreValue';
import { useAskStore } from '../../../store/askStore';
import { LevelPick } from '../../Ask/LevelPick';
import { Strand } from '../../Ask/Strand';
import { useAccount } from '../../../ai/ask/account';
import { SocketContext } from '../sockets';
import { TakesPad } from '../TakesPad';
import type { FaceProps } from './index';
import './audio.talkback.css';

const loudness = () => {
    const { talk } = useAskStore.getState();
    return talk ? Math.max(talk.hears(), talk.says()) : 0;
};

export default function AssistantFace({ node }: FaceProps) {
    const session = useCoreRuntime((state) => state.binding?.session);
    const calling = Number(useCoreValue(`${node.id}.calling`) ?? 0) > 0;
    const account = useAccount((state) => state.account);
    const socketOf = useContext(SocketContext);
    return <div className="assistant-face" data-core-live-panel="audio.talkback" onMouseDown={(event) => event.stopPropagation()}>
        {socketOf('call')}
        <TakesPad node={node.id} port="call"><button
            type="button"
            className="assistant-face__talk"
            aria-label={calling ? 'Mute yourself' : 'Talk to the assistant'}
            aria-pressed={calling}
            onClick={(event) => {
                if (event.detail) event.currentTarget.blur();
                void session?.fire(`${node.id}.call`);
            }}
        >
            <Strand mood={calling ? 'listening' : 'still'} level={loudness} width={104} height={26} />
            <span>{calling ? 'Mute' : 'Talk'}</span>
        </button></TakesPad>
        {socketOf('thinking')}
        {account && <TakesPad node={node.id} port="thinking"><LevelPick account={account} /></TakesPad>}
    </div>;
}
