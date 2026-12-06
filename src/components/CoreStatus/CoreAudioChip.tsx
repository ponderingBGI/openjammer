/**
 * CoreAudioChip — where the old engine showed its health, a served patch
 * shows its sound card: the device, the rate, how far ahead the engine runs
 * and how often the card was given silence. All of it is what `audio`
 * answered, read again every two seconds and on every `underrun`.
 *
 * Quiet by default: an idle dot while the engine plays nothing, an ok dot
 * while it plays, a warning dot (and the count in words) once it underran.
 */

import { StatusDot, type StatusDotStatus } from '@openjammer/oj-ui';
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
            <span className="oj-core-audio" title={why} aria-label={why} data-state="off">
                <StatusDot status="idle" aria-hidden="true" />
                <span className="oj-core-audio__label">No sound card</span>
            </span>
        );
    }

    const status: StatusDotStatus = audio.underruns > 0 ? 'warn' : audio.muted ? 'idle' : 'ok';
    const sentence = describeAudio(audio);
    const device = audio.device === 'null' ? 'Null device' : audio.device;
    return (
        <span className="oj-core-audio" title={sentence} aria-label={sentence} data-state={status} data-testid="core-audio">
            <StatusDot status={status} aria-hidden="true" />
            <span className="oj-core-audio__label">{device}</span>
            <span className="oj-core-audio__figures">
                {formatRate(audio.rate)} · {audio.latencyMs.toFixed(0)} ms
            </span>
            {audio.underruns > 0 && (
                <span className="oj-core-audio__underruns">
                    {audio.underruns} underrun{audio.underruns === 1 ? '' : 's'}
                </span>
            )}
        </span>
    );
}
