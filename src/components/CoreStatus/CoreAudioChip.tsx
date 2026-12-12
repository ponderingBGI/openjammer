/**
 * CoreAudioChip — where the old engine showed its health, a served patch
 * shows its sound card: the device, the rate, how far ahead the engine runs
 * and how often the card was given silence. All of it is what `audio`
 * answered, read again every two seconds and on every `underrun`.
 *
 * Quiet by default: the device name sits in an idle pill while the engine
 * plays nothing, an ok pill while it plays, a warning pill (and the count in
 * words) once it underran.
 */

import { StatusPill, type StatusPillStatus, Hint } from '@openjammer/oj-ui';
import { useCoreLive } from '../../core/coreLiveStore';
import { describeAudio, formatRate } from '../../core/coreLive';
import './CoreAudioChip.css';

export function CoreAudioChip() {
    const audio = useCoreLive((state) => state.audio);
    const known = useCoreLive((state) => state.audioKnown);
    if (!known) return null;

    if (!audio) {
        const why = 'The engine plays nothing: it was started without a sound card (oj serve --play).';
        return (
            <Hint hint={why}><span className="oj-core-audio" aria-label={why} data-state="off">
                <StatusPill status="idle" className="oj-core-audio__label">
                    No sound card
                </StatusPill>
            </span></Hint>
        );
    }

    const status: StatusPillStatus = audio.underruns > 0 ? 'warn' : audio.muted ? 'idle' : 'ok';
    const sentence = describeAudio(audio);
    const device = audio.device === 'null' ? 'Null device' : audio.device;
    return (
        <Hint hint={sentence}><span className="oj-core-audio" aria-label={sentence} data-state={status} data-testid="core-audio">
            <StatusPill status={status} className="oj-core-audio__label">
                {device}
            </StatusPill>
            <span className="oj-core-audio__figures">
                {formatRate(audio.rate)} · {audio.latencyMs.toFixed(0)} ms
            </span>
            {audio.underruns > 0 && (
                <span className="oj-core-audio__underruns">
                    {audio.underruns} underrun{audio.underruns === 1 ? '' : 's'}
                </span>
            )}
        </span></Hint>
    );
}
