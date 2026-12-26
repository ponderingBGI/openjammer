/**
 * Settings, the sound: what the engine plays on and how fast it answers, the
 * rows of its settings (`children`, out of `settings.ts`), and what was
 * measured. What it shows is what the engine says.
 *
 * The latency is no setting: it is the shortest the card holds, found by
 * itself (`useCoreLatency`). A remembered device that is gone gives way to the
 * default, said here.
 */

import { useEffect, type ReactNode } from 'react';
import { HINTS } from '../../hints';
import {
    Button,
    Callout,
    Chip,
    Spinner,
    StatusPill,
    Surface,
} from '@openjammer/oj-ui';
import type { StatusPillStatus } from '@openjammer/oj-ui';
import type { LatencyClassification } from '../../store/audioStore';
import { inWebCore } from '../../core/coreSwitch';
import { classifyLatency } from '../../core/latency';
import { detectLowLatencyDevice } from '../../utils/audioDeviceDetection';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { formatRate } from '../../core/coreLive';
import {
    listDevices,
    loadRemembered,
    useCoreAudioSettings,
} from '../../core/coreAudioSettings';
import { openExternal } from '../../ai/tauri';
import { deviceLabel, NULL } from './audioChoices';
import { latencyDocsUrl } from './latencyDocs';
import './AudioSettingsPanel.css';

const LATENCY_VERDICT: Record<LatencyClassification, string> = {
    excellent: 'Perfect for live performance',
    good: 'Great for playing live',
    acceptable: 'Usable, with a slight delay',
    poor: 'Noticeable delay',
    bad: 'Too much delay for live playing',
};

/** Classification → the verdict's status pill, as on the browser engine's Audio tab. */
function latencyStatus(c: LatencyClassification): StatusPillStatus {
    if (c === 'excellent' || c === 'good') return 'ok';
    if (c === 'acceptable') return 'warn';
    return 'bad';
}

/** What plays now, the rows of the sound (`children`), and what was measured. */
export function CoreAudioSettings({ children }: { children?: ReactNode }) {
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const status = useCoreRuntime((s) => s.status);
    const audio = useCoreLive((s) => s.audio);
    const input = useCoreLive((s) => s.input);
    const audioKnown = useCoreLive((s) => s.audioKnown);
    const remembered = useCoreAudioSettings((s) => s.remembered);
    const live = status === 'live' && session !== null;
    const isUsb = audio ? detectLowLatencyDevice(audio.device) : false;
    // The devices, when the tab opens and whenever the device in use changes
    // (another client, or a card that was lost and came back).
    const deviceInUse = `${audio?.device ?? ''}|${input?.device ?? ''}`;
    useEffect(() => {
        // A page has no devices to list: the browser's sound is its sound.
        if (live && !inWebCore()) void listDevices(session);
    }, [live, session, deviceInUse]);
    useEffect(() => {
        void loadRemembered();
    }, []);

    // The headline is what a note played on the keys waits for: the engine's
    // lead over the card. With an input, the breakdown adds its round trip.
    const headline = audio?.latencyMs ?? 0;
    const classification = classifyLatency(headline);
    const roundTrip = audio && input ? audio.latencyMs + input.latencyMs : null;
    const showTips = Boolean(audio && (classification === 'poor' || classification === 'bad'));

    // Only that it plays elsewhere is known here: the remembered output may be
    // unplugged, or another client may have moved the patch.
    const otherThanRemembered = remembered?.device && audio && audio.device !== remembered.device
        ? remembered.device
        : null;

    // In a page the browser's sound is the sound: no device, buffer or rate to choose.
    if (inWebCore()) {
        return (
            <div className="oj-set oj-aud">
                <Surface className="oj-aud-hero" elevation="raised" radius="lg" role="status" aria-live="polite">
                    {audio ? (
                        <div className="oj-aud-hero-main">
                            <div className="oj-aud-hero-state">
                                <span className="oj-aud-ms">
                                    <span className="oj-aud-ms-num">{Math.round(headline)}</span> ms
                                </span>
                                <StatusPill status={latencyStatus(classification)} className="oj-aud-verdict">
                                    {LATENCY_VERDICT[classification]}
                                </StatusPill>
                            </div>
                            <div className="oj-aud-hero-meta">
                                <Chip hint={HINTS.pageOutput}>This browser</Chip>
                                <Chip>{formatRate(audio.rate)}</Chip>
                                {audio.muted && <Chip>Held</Chip>}
                            </div>
                        </div>
                    ) : (
                        <div className="oj-aud-hero-state">
                            <Spinner size={18} />
                        </div>
                    )}
                </Surface>
            </div>
        );
    }

    return (
        <div className="oj-set oj-aud">
            <Surface className="oj-aud-hero" elevation="raised" radius="lg" role="status" aria-live="polite">
                {!live ? (
                    <div className="oj-aud-hero-main">
                        <div className="oj-aud-hero-state">
                            <span className="oj-aud-verdict">Not connected to the engine</span>
                        </div>
                        <span className="oj-set-row__desc">The sound settings appear once the engine answers.</span>
                    </div>
                ) : !audioKnown ? (
                    <div className="oj-aud-hero-state">
                        <Spinner size={18} />
                        <span className="oj-aud-verdict">Asking the engine…</span>
                    </div>
                ) : !audio ? (
                    <div className="oj-aud-hero-main">
                        <div className="oj-aud-hero-state">
                            <span className="oj-aud-verdict">The engine plays no sound</span>
                        </div>
                        <span className="oj-set-row__desc">
                            It was started without a sound card. Start it with <code>--play</code> to choose one here.
                        </span>
                    </div>
                ) : (
                    <div className="oj-aud-hero-main">
                        <div className="oj-aud-hero-state">
                            <span className="oj-aud-ms">
                                <span className="oj-aud-ms-num">{Math.round(headline)}</span> ms
                            </span>
                            <StatusPill
                                status={audio.device === NULL ? 'idle' : latencyStatus(classification)}
                                className="oj-aud-verdict"
                            >
                                {audio.device === NULL ? 'Playing on no sound card' : LATENCY_VERDICT[classification]}
                            </StatusPill>
                        </div>
                        <div className="oj-aud-hero-meta">
                            <Chip>Core engine</Chip>
                            <Chip>{formatRate(audio.rate)}</Chip>
                            {isUsb && <Chip tone="success">USB interface</Chip>}
                            {audio.underruns > 0 && (
                                <Chip tone="warning">
                                    {audio.underruns} dropout{audio.underruns === 1 ? '' : 's'}
                                </Chip>
                            )}
                            {audio.muted && <Chip>Held</Chip>}
                        </div>
                    </div>
                )}
            </Surface>

            {otherThanRemembered && (
                <Callout variant="info" title="Playing on another output">
                    The app starts the engine on {deviceLabel(otherThanRemembered)}, and it plays on {deviceLabel(audio!.device)} now. Pick {deviceLabel(otherThanRemembered)} to go back to it.
                </Callout>
            )}

            {children}

            {showTips && (
                    <Callout variant="tip" title="How to go faster">
                        <ul className="oj-aud-tips">
                            <li>Use wired headphones, not Bluetooth.</li>
                            <li>Close other apps using audio.</li>
                            <li>Play through a USB audio interface.</li>
                        </ul>
                        <Button variant="link" hint={HINTS.latencyDocs} onClick={() => void openExternal(latencyDocsUrl())}>
                            On this computer
                        </Button>
                    </Callout>
            )}

            {audio && <details className="oj-aud-advanced">
                <summary>Measured</summary>
                <div className="oj-aud-advanced-body">
                        <div className="oj-aud-breakdown">
                            <div className="oj-aud-bd-row">
                                <span className="oj-aud-bd-label">Backend</span>
                                <span className="oj-set-value">Core engine (oj serve)</span>
                            </div>
                            <div className="oj-aud-bd-row">
                                <span className="oj-aud-bd-label">Card period</span>
                                <span className="oj-set-value">{audio.period} frames</span>
                            </div>
                            <div className="oj-aud-bd-row">
                                <span className="oj-aud-bd-label">Engine ahead</span>
                                <span className="oj-set-value">{audio.latencyMs.toFixed(1)} ms</span>
                            </div>
                            {input && (
                                <div className="oj-aud-bd-row">
                                    <span className="oj-aud-bd-label">Input</span>
                                    <span className="oj-set-value">{input.latencyMs.toFixed(1)} ms</span>
                                </div>
                            )}
                            {roundTrip !== null && (
                                <div className="oj-aud-bd-row oj-aud-bd-total">
                                    <span className="oj-aud-bd-label">Round-trip</span>
                                    <span className="oj-set-value">{roundTrip.toFixed(1)} ms</span>
                                </div>
                            )}
                        </div>
                </div>
            </details>}

        </div>
    );
}
