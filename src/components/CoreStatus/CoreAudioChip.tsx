/**
 * CoreAudioChip — the sound, only when something is wrong with it: an engine
 * without a sound card, a card that went away, or one that was given silence,
 * with how often.
 * Pressing it opens Audio health, which says what to do about it. The card,
 * its rate and its latency are said there and in the hint, not up here, where
 * a long name would be cut off.
 *
 * All of it is what `audio` answered, read again every two seconds and on
 * every `underrun`.
 */

import { Hint, StatusPill } from '@openjammer/oj-ui';
import { useCoreLive } from '../../core/coreLiveStore';
import { describeAudio, describeLosses, NO_CARD } from '../../core/coreLive';
import './CoreAudioChip.css';

const openHealth = () => window.dispatchEvent(new CustomEvent('openjammer:toggle-audio-health'));

export function CoreAudioChip() {
    const audio = useCoreLive((state) => state.audio);
    const known = useCoreLive((state) => state.audioKnown);
    const none = !audio || audio.device === NO_CARD;
    if (!known || (!none && audio.underruns === 0 && !audio.losses)) return null;

    const sentence = audio
        ? describeAudio(audio)
        : 'The engine plays nothing: it was started without a sound card (oj serve --play).';
    return (
        <Hint hint={sentence}>
            <button type="button" className="oj-core-audio" aria-label={sentence} data-testid="core-audio" onClick={openHealth}>
                <StatusPill status={none ? 'idle' : 'warn'}>
                    {none ? NO_CARD : audio.losses ? describeLosses(audio.losses).short : `${audio.underruns} dropout${audio.underruns === 1 ? '' : 's'}`}
                </StatusPill>
            </button>
        </Hint>
    );
}
