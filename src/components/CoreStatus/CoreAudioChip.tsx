/**
 * CoreAudioChip — the sound, only when there is something to do about it: an
 * engine without a sound card, or a card that went away. And before it goes
 * wrong, a job of the computer's own that was held back in an earlier set.
 * Dropouts are not said here: who did not hear one would only worry. Settings
 * and Audio health count them.
 * Pressing it opens Audio health, which says what to do about it. The card,
 * its rate and its latency are said there and in the hint, not up here, where
 * a long name would be cut off.
 *
 * All of it is what `audio` answered, read again every two seconds and on
 * every `underrun`.
 */

import { Hint, StatusPill } from '@openjammer/oj-ui';
import { useEffect } from 'react';
import { followHeldJobs, useHeldJobs } from '../../core/heldJobs';
import { useCoreLive } from '../../core/coreLiveStore';
import { describeAudio, describeLosses, NO_CARD } from '../../core/coreLive';
import './CoreAudioChip.css';

const openHealth = () => window.dispatchEvent(new CustomEvent('openjammer:toggle-audio-health'));

export function CoreAudioChip() {
    const audio = useCoreLive((state) => state.audio);
    const known = useCoreLive((state) => state.audioKnown);
    const none = !audio || audio.device === NO_CARD;
    // A job held back in an earlier set runs again since the app was closed.
    const job = useHeldJobs((state) => state.free.find((name) => state.known.includes(name)));
    useEffect(followHeldJobs, []);
    const well = !none && !audio.losses;
    if (!known || (well && !job)) return null;

    const { status, short, sentence } = said();
    return (
        <Hint hint={sentence}>
            <button type="button" className="oj-core-audio" aria-label={sentence} data-testid="core-audio" onClick={openHealth}>
                <StatusPill status={status}>
                    {short}
                </StatusPill>
            </button>
        </Hint>
    );

    function said(): { status: 'idle' | 'warn'; short: string; sentence: string } {
        if (!audio) return { status: 'idle', short: NO_CARD, sentence: 'The engine plays nothing: it was started without a sound card (oj serve --play).' };
        const sentence = describeAudio(audio);
        if (none) return { status: 'idle', short: NO_CARD, sentence };
        if (audio.losses) return { status: 'warn', short: describeLosses(audio.losses).short, sentence };
        return { status: 'warn', short: `${job} can stop the sound`, sentence: `${job} runs on this computer from time to time and can stop the sound for a moment. Press to hold it back.` };
    }
}
