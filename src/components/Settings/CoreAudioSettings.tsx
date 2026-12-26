/**
 * Settings -> Audio on the core (`?core=1`): the same tab, on the engine that
 * serves the patch.
 *
 * Same layout as the engine-era panel (`AudioSettingsPanel.tsx`): the latency
 * hero, Devices and a collapsed Advanced. What it
 * shows is what the engine says (`audio`, `devices`); what it changes is a
 * request the engine answers (`audio device|input|rate`):
 *
 * - The output and the input change the moment one is picked: the engine opens
 *   the new device before it lets the old one go, so one that cannot be opened
 *   changes nothing and its reason is shown.
 * - The sample rate reopens the card for a moment, and waits while a take
 *   records or the transport plays.
 * - The latency is no setting: it is the shortest the card holds, found by
 *   itself (`useCoreLatency`).
 * - In the desktop app every change is remembered, and the next engine starts
 *   on it; a remembered device that is gone gives way to the default, said here.
 */

import { useEffect, useState } from 'react';
import { RowLabel } from './RowLabel';
import { HINTS } from '../../hints';
import {
    Button,
    Callout,
    Chip,
    DeviceSelect,
    SegmentedControl,
    Select,
    Slider,
    Spinner,
    StatusPill,
    Surface, Toggle,
} from '@openjammer/oj-ui';
import type { StatusPillStatus } from '@openjammer/oj-ui';
import { setInTime, useInTime } from '../../song/inTime';
import { setTempoFollows, useTempoFollows } from '../../song/tempoFollow';
import { useArrangementStore } from '../../store/arrangementStore';
import { useAudioStore, type LatencyClassification } from '../../store/audioStore';
import { inWebCore } from '../../core/coreSwitch';
import { classifyLatency } from '../../core/latency';
import { detectLowLatencyDevice } from '../../utils/audioDeviceDetection';
import { setCoreLevel, useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { formatRate } from '../../core/coreLive';
import {
    changeAudio,
    listDevices,
    loadRemembered,
    useCoreAudioSettings,
} from '../../core/coreAudioSettings';
import { openExternal } from '../../ai/tauri';
import { deviceLabel, inputsToChoose, NULL, outputsToChoose, ratesToChoose } from './audioChoices';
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

/** Off at first: it changes what a hand did. */
function InTimeRow() {
    const on = useInTime((state) => state.on);
    return <Toggle checked={on} onChange={setInTime} label="Snap to the beat" description="A note you play a little off lands on the beat. Rolls and slides stay as you played them." />;
}

/** Off at first: most music keeps one tempo, and a song that does is easier to go on with. */
function TempoFollowsRow() {
    const on = useTempoFollows((state) => state.on);
    return <Toggle checked={on} onChange={setTempoFollows} label="Tempo follows your playing" description="Slow down or speed up, and the beat of the song goes with you. Everything else you add is on that beat." />;
}

export function CoreAudioSettings() {
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const status = useCoreRuntime((s) => s.status);
    const audio = useCoreLive((s) => s.audio);
    const input = useCoreLive((s) => s.input);
    const audioKnown = useCoreLive((s) => s.audioKnown);
    const { outputs, inputs, listed, changing, refused, remembered } = useCoreAudioSettings();
    const velocity = useAudioStore((s) => s.defaultVelocity);
    const setVelocity = useAudioStore((s) => s.setDefaultVelocity);
    const playingSong = useArrangementStore((s) => s.isPlaying);
    const [outputOpen, setOutputOpen] = useState(false);
    const [inputOpen, setInputOpen] = useState(false);
    /** The output turned here: its volume stays in reach at full, too. */
    const [turned, setTurned] = useState<string | null>(null);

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

    const pickOutput = (id: string) => {
        setOutputOpen(false);
        void changeAudio(session, 'device', id);
    };
    const pickInput = (id: string) => {
        setInputOpen(false);
        void changeAudio(session, 'input', id);
    };

    // The headline is what a note played on the keys waits for: the engine's
    // lead over the card. With an input, the breakdown adds its round trip.
    const headline = audio?.latencyMs ?? 0;
    const classification = classifyLatency(headline);
    const roundTrip = audio && input ? audio.latencyMs + input.latencyMs : null;
    const showTips = Boolean(audio && (classification === 'poor' || classification === 'bad'));

    const { value: outputValue, items: outputItems } = outputsToChoose(audio, outputs, remembered);
    const { value: inputValue, items: inputItems } = inputsToChoose(input, inputs, remembered);

    const current = outputs.find((d) => d.current);
    const rateOptions = ratesToChoose(audio, outputs);
    const ownRate = current?.rate;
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
                <section className="oj-set-section">
                    <div className="oj-set-row">
                        <div className="oj-set-row__text">
                            <span className="oj-set-row__label">Key velocity</span>
                        </div>
                        <div className="oj-set-row__control oj-aud-slider">
                            <Slider aria-label="Key velocity" min={0.05} max={1} step={0.05} value={velocity} onChange={setVelocity} />
                            <output className="oj-set-value">{Math.round(velocity * 100)}%</output>
                        </div>
                    </div>
                    <InTimeRow />
                    <TempoFollowsRow />
                </section>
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

            {refused && (
                <Callout variant="warning" title="The engine kept what it had">
                    {refused}
                </Callout>
            )}
            {otherThanRemembered && !refused && (
                <Callout variant="info" title="Playing on another output">
                    The app starts the engine on {deviceLabel(otherThanRemembered)}, and it plays on {deviceLabel(audio!.device)} now. Pick {deviceLabel(otherThanRemembered)} to go back to it.
                </Callout>
            )}

            <section className="oj-set-section" aria-label="Devices">
                <div className="oj-set-row oj-aud-pick">
                    <RowLabel words={HINTS.setOutput}>Output</RowLabel>
                    <div className="oj-set-row__control">
                        <DeviceSelect
                            className="oj-aud-device"
                            ariaLabel="Output device"
                            items={outputItems}
                            value={outputValue}
                            open={outputOpen}
                            disabled={!live || !audio || changing !== null || !listed}
                            onToggle={() => setOutputOpen((value) => !value)}
                            onSelect={pickOutput}
                        />
                    </div>
                </div>
                {/* Said on screen only while it matters: with the song playing, everyone hears the pause. */}
                {(changing === 'device' || (playingSong && audio)) && <p className="oj-set-note">Switching pauses the sound for a moment.</p>}

                {/* Where the system's own volume does not reach the card, or the patch is turned down on top of it. */}
                {live && audio?.level !== undefined && audio.device !== NULL && (audio.direct || audio.level < 1 || turned === audio.device) && (
                    <div className="oj-set-row">
                        <RowLabel words={HINTS.setLevel}>Volume</RowLabel>
                        <div className="oj-set-row__control oj-aud-slider">
                            <Slider aria-label="Volume" min={0} max={1} step={0.01} value={audio.level} onChange={(level) => { setTurned(audio.device); void setCoreLevel(session, level); }} />
                            <output className="oj-set-value">{Math.round(audio.level * 100)}%</output>
                        </div>
                    </div>
                )}

                <div className="oj-set-row oj-aud-pick">
                    <RowLabel words={HINTS.setInput}>Input</RowLabel>
                    <div className="oj-set-row__control">
                        <DeviceSelect
                            className="oj-aud-device"
                            ariaLabel="Input device"
                            items={inputItems}
                            value={inputValue}
                            open={inputOpen}
                            disabled={!live || changing !== null || !listed}
                            onToggle={() => setInputOpen((value) => !value)}
                            onSelect={pickInput}
                        />
                    </div>
                </div>
            </section>

            <section className="oj-set-section" aria-label="Latency">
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
            </section>

            <section className="oj-set-section" aria-label="Playing">
                <InTimeRow />
                <TempoFollowsRow />
            </section>

            <details className="oj-aud-advanced">
                <summary>Advanced</summary>
                <div className="oj-aud-advanced-body">
                    <div className="oj-set-row">
                        <RowLabel
                            words={{
                                hint: ownRate !== undefined && ownRate === audio?.rate ? 'The rate of the card' : 'Sample rate',
                                explain: audio
                                    ? `The patch runs at ${formatRate(audio.rate)}, the card's rate: nothing is resampled. A change waits while a take records or the transport plays.`
                                    : 'Set by the sound card the engine plays on.',
                            }}
                        >
                            Sample rate
                        </RowLabel>
                        <div className="oj-set-row__control">
                            {rateOptions.length <= 4 ? (
                                <SegmentedControl
                                    aria-label="Sample rate"
                                    value={String(audio?.rate ?? '')}
                                    disabled={!audio || changing !== null}
                                    options={rateOptions.map((rate) => ({ value: String(rate), label: formatRate(rate) }))}
                                    onChange={(value) => void changeAudio(session, 'rate', Number(value))}
                                />
                            ) : (
                                <Select
                                    aria-label="Sample rate"
                                    value={audio?.rate ?? ''}
                                    disabled={!audio || changing !== null}
                                    onChange={(e) => void changeAudio(session, 'rate', Number(e.target.value))}
                                >
                                    {rateOptions.map((rate) => (
                                        <option key={rate} value={rate}>
                                            {formatRate(rate)}
                                        </option>
                                    ))}
                                </Select>
                            )}
                        </div>
                    </div>

                    <div className="oj-set-row">
                        <div className="oj-set-row__text">
                            <RowLabel words={HINTS.setVelocity}>Key velocity</RowLabel>
                        </div>
                        <div className="oj-set-row__control oj-aud-slider">
                            <Slider aria-label="Key velocity" min={0.05} max={1} step={0.05} value={velocity} onChange={setVelocity} />
                            <output className="oj-set-value">{Math.round(velocity * 100)}%</output>
                        </div>
                    </div>

                    {audio && (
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
                    )}
                </div>
            </details>

        </div>
    );
}
