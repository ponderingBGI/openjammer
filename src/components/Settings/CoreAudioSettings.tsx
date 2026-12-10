/**
 * Settings -> Audio on the core (`?core=1`): the same tab, on the engine that
 * serves the patch.
 *
 * Same layout as the engine-era panel (`AudioSettingsPanel.tsx`): the latency
 * hero, Devices, Latency, a collapsed Advanced, and a staged Apply. What it
 * shows is what the engine says (`audio`, `devices`); what it changes is a
 * request the engine answers (`audio device|input|rate|latency`):
 *
 * - The output and the input change the moment one is picked: the engine opens
 *   the new device before it lets the old one go, so one that cannot be opened
 *   changes nothing and its reason is shown.
 * - Low latency, the buffer and the sample rate are staged and applied on the
 *   player's command, since each reopens the card for a moment (about the
 *   latency of silence), and the rate waits while a take records or the
 *   transport plays.
 * - Low latency defaults ON (staged, never applied by itself) when the output
 *   is a USB interface, as before (A4).
 * - In the desktop app every change is remembered, and the next engine starts
 *   on it; a remembered device that is gone gives way to the default, said here.
 */

import { useEffect, useRef, useState } from 'react';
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
    Surface,
    Toggle,
} from '@openjammer/oj-ui';
import type { StatusPillStatus } from '@openjammer/oj-ui';
import { useAudioStore, type LatencyClassification } from '../../store/audioStore';
import { inWebCore } from '../../core/coreSwitch';
import { classifyLatency } from '../../audio/executor/latency';
import { detectLowLatencyDevice } from '../../utils/audioDeviceDetection';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { formatRate, type CoreAudio } from '../../core/coreLive';
import {
    BUFFER_MS,
    LOW_LATENCY_MS,
    bufferFor,
    changeAudio,
    listDevices,
    loadRemembered,
    useCoreAudioSettings,
    type BufferChoice,
} from '../../core/coreAudioSettings';
import { LowLatencyGuide } from '../Guides';
import { useLowLatencyGuide } from '../../store/guideStore';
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

const BUFFER_OPTIONS: { value: BufferChoice; label: string }[] = [
    { value: 'interactive', label: 'Interactive' },
    { value: 'balanced', label: 'Balanced' },
    { value: 'playback', label: 'Playback' },
];

const COMMON_RATES = [44_100, 48_000, 96_000];

/** The null device: it plays nothing (for computers without a sound card). */
const NULL = 'null';

/**
 * From an engine that does not say what latency was asked of it: a latency it
 * reports at or below this is the Low latency setting (it rounds up to whole
 * blocks).
 */
const LOW_LATENCY_REPORTED_MS = LOW_LATENCY_MS + 2;

/** What plays, as the controls show it: the latency asked for, not the longer one a card's period can make of it. */
function stagedFrom(audio: CoreAudio): Staged {
    const asked = audio.askedMs;
    return asked === null || asked === undefined
        ? { rate: audio.rate, lowLatency: audio.latencyMs <= LOW_LATENCY_REPORTED_MS, buffer: bufferFor(audio.latencyMs) }
        : { rate: audio.rate, lowLatency: asked <= LOW_LATENCY_MS, buffer: bufferFor(asked) };
}

interface Staged {
    rate: number;
    lowLatency: boolean;
    buffer: BufferChoice;
}

function deviceLabel(name: string): string {
    return name === NULL ? 'None (plays nothing)' : name;
}

export function CoreAudioSettings() {
    const session = useCoreRuntime((s) => s.binding?.session ?? null);
    const status = useCoreRuntime((s) => s.status);
    const audio = useCoreLive((s) => s.audio);
    const input = useCoreLive((s) => s.input);
    const audioKnown = useCoreLive((s) => s.audioKnown);
    const { outputs, inputs, listed, changing, refused, remembered } = useCoreAudioSettings();
    const lowLatencyUserSet = useAudioStore((s) => s.lowLatencyUserSet);
    const setLowLatencyUserSet = useAudioStore((s) => s.setLowLatencyUserSet);
    const velocity = useAudioStore((s) => s.defaultVelocity);
    const setVelocity = useAudioStore((s) => s.setDefaultVelocity);
    const lowLatencyGuide = useLowLatencyGuide();
    const [outputOpen, setOutputOpen] = useState(false);
    const [inputOpen, setInputOpen] = useState(false);

    const live = status === 'live' && session !== null;
    const isUsb = audio ? detectLowLatencyDevice(audio.device) : false;
    const playing: Staged | null = audio ? stagedFrom(audio) : null;
    // A USB interface defaults to Low latency, staged until Apply (A4): the
    // player chooses the moment the card reopens, and an explicit choice wins.
    const proposed: Staged | null = playing && isUsb && !lowLatencyUserSet && !playing.lowLatency
        ? { ...playing, lowLatency: true }
        : playing;
    const [staged, setStaged] = useState<Staged | null>(proposed);
    const playingKey = playing ? `${playing.rate}:${playing.lowLatency}:${playing.buffer}:${isUsb}:${audio?.device}` : '';
    const playedBefore = useRef(playing);
    const deviceBefore = useRef(audio?.device);
    useEffect(() => {
        // `proposed` follows from what plays: take it whenever that changes,
        // and not when the toggle marks the choice as the player's own, which
        // would throw away what was just staged. What the player staged and
        // the engine has not taken yet (a rate refused while a transport
        // rolls, after the latency was taken) stays, so Apply can try again.
        const before = playedBefore.current;
        playedBefore.current = playing;
        // Another output may not play a rate staged for the one before:
        // a rate is kept for a retry on the same output only.
        const sameOutput = deviceBefore.current === audio?.device;
        deviceBefore.current = audio?.device;
        setStaged((was) => {
            if (!was || !before || !proposed) return proposed;
            return {
                rate: was.rate === before.rate || !sameOutput ? proposed.rate : was.rate,
                lowLatency: was.lowLatency === before.lowLatency ? proposed.lowLatency : was.lowLatency,
                buffer: was.buffer === before.buffer ? proposed.buffer : was.buffer,
            };
        });
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [playingKey]);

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

    const pending = staged ?? proposed;
    const latencyFor = (s: Staged) => (s.lowLatency ? LOW_LATENCY_MS : BUFFER_MS[s.buffer]);
    const latencyChanged = Boolean(
        pending && playing && (pending.lowLatency !== playing.lowLatency || (!pending.lowLatency && pending.buffer !== playing.buffer)),
    );
    const rateChanged = Boolean(pending && playing && pending.rate !== playing.rate);
    const hasChanges = latencyChanged || rateChanged;

    const apply = async () => {
        if (!pending) return;
        if (latencyChanged && !(await changeAudio(session, 'latency', latencyFor(pending)))) return;
        if (rateChanged) await changeAudio(session, 'rate', pending.rate);
    };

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
    const showTips = Boolean(audio && (classification === 'poor' || classification === 'bad') && !pending?.lowLatency);

    const defaultOutput = outputs.find((d) => d.isDefault)?.name;
    const outputValue = !audio
        ? 'default'
        : remembered && remembered.device === undefined && audio.device === defaultOutput
            ? 'default'
            : audio.device;
    const outputItems = [
        { id: 'default', label: defaultOutput ? `System Default (${defaultOutput})` : 'System Default' },
        ...outputs
            .filter((d) => d.name !== NULL)
            .map((d) => ({ id: d.name, label: d.name, lowLatency: detectLowLatencyDevice(d.name) })),
        { id: NULL, label: deviceLabel(NULL) },
    ];
    // A device in use that the list does not have (one that is away) is still shown.
    if (audio && !outputItems.some((item) => item.id === outputValue)) {
        outputItems.push({ id: audio.device, label: audio.device });
    }
    const defaultInput = inputs.find((d) => d.isDefault)?.name;
    const inputValue = !input
        ? 'off'
        : remembered && remembered.input === 'default' && input.device === defaultInput
            ? 'default'
            : input.device;
    const inputItems = [
        { id: 'off', label: 'No input' },
        { id: 'default', label: defaultInput ? `System Default (${defaultInput})` : 'System Default' },
        ...inputs
            .filter((d) => d.name !== NULL)
            .map((d) => ({ id: d.name, label: d.name, lowLatency: detectLowLatencyDevice(d.name) })),
        { id: NULL, label: 'Silence (null)' },
    ];
    if (input && !inputItems.some((item) => item.id === inputValue)) {
        inputItems.push({ id: input.device, label: input.device });
    }

    const current = outputs.find((d) => d.current);
    const rateOptions = Array.from(new Set([...(current?.rates.length ? current.rates : COMMON_RATES), ...(playing ? [playing.rate] : [])]))
        .sort((a, b) => a - b);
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
                            <div className="oj-aud-hero-meta" title="The browser plays on the system's sound output: choose it in the system's sound settings">
                                <Chip>This browser</Chip>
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
                                    {audio.underruns} underrun{audio.underruns === 1 ? '' : 's'}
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

            <section className="oj-set-section">
                <h3 className="oj-set-section__title">Devices</h3>

                <div className="oj-set-row">
                    <div className="oj-set-row__text">
                        <span className="oj-set-row__label">Output</span>
                        <span className="oj-set-row__desc">
                            {changing === 'device'
                                ? 'Switching… the sound pauses for a moment.'
                                : audio
                                    ? 'Where the engine sends sound. Switching pauses it for a moment.'
                                    : 'The engine was started without a sound card.'}
                        </span>
                    </div>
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

                <div className="oj-set-row">
                    <div className="oj-set-row__text">
                        <span className="oj-set-row__label">Input</span>
                        <span className="oj-set-row__desc">
                            {changing === 'input'
                                ? 'Switching…'
                                : 'What Audio In nodes hear. Use headphones to avoid feedback.'}
                        </span>
                    </div>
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

            <section className="oj-set-section">
                <h3 className="oj-set-section__title">Latency</h3>

                <Toggle
                    label="Low latency"
                    description={
                        isUsb
                            ? `On by default for your USB interface: the engine runs ${LOW_LATENCY_MS} ms ahead of the card.`
                            : `Runs the engine ${LOW_LATENCY_MS} ms ahead of the card for the tightest timing. Best with a USB interface; turn it off if you hear dropouts.`
                    }
                    checked={pending?.lowLatency ?? false}
                    disabled={!audio}
                    onChange={(checked) => {
                        if (!pending) return;
                        setStaged({ ...pending, lowLatency: checked });
                        setLowLatencyUserSet(true);
                    }}
                />

                {showTips && (
                    <Callout variant="tip" title="How to go faster">
                        <ul className="oj-aud-tips">
                            <li>Turn on <strong>Low latency</strong> above.</li>
                            <li>Use wired headphones, not Bluetooth.</li>
                            <li>Close other apps using audio.</li>
                            <li>Play through a USB audio interface.</li>
                        </ul>
                    </Callout>
                )}

                <div className="oj-set-actions">
                    <Button variant="secondary" onClick={lowLatencyGuide.open}>
                        Set up low latency…
                    </Button>
                </div>
            </section>

            <details className="oj-aud-advanced">
                <summary>Advanced</summary>
                <div className="oj-aud-advanced-body">
                    <div className="oj-set-row">
                        <div className="oj-set-row__text">
                            <span className="oj-set-row__label">
                                Sample rate
                                {pending && ownRate === pending.rate && <Chip>Device rate</Chip>}
                            </span>
                            <span className="oj-set-row__desc">
                                {audio
                                    ? `The patch runs at ${formatRate(audio.rate)}, the card's rate: nothing is resampled. A change waits while a take records or the transport plays.`
                                    : 'Set by the sound card the engine plays on.'}
                            </span>
                        </div>
                        <div className="oj-set-row__control">
                            {rateOptions.length <= 4 ? (
                                <SegmentedControl
                                    aria-label="Sample rate"
                                    value={String(pending?.rate ?? '')}
                                    disabled={!audio}
                                    options={rateOptions.map((rate) => ({ value: String(rate), label: formatRate(rate) }))}
                                    onChange={(value) => pending && setStaged({ ...pending, rate: Number(value) })}
                                />
                            ) : (
                                <Select
                                    aria-label="Sample rate"
                                    value={pending?.rate ?? ''}
                                    disabled={!audio}
                                    onChange={(e) => pending && setStaged({ ...pending, rate: Number(e.target.value) })}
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
                            <span className="oj-set-row__label">Buffer</span>
                            <span className="oj-set-row__desc">
                                {pending?.lowLatency
                                    ? 'Low latency overrides this.'
                                    : `How far the engine runs ahead of the card: ${BUFFER_MS.interactive}, ${BUFFER_MS.balanced} or ${BUFFER_MS.playback} ms. More is safer from dropouts.`}
                            </span>
                        </div>
                        <div className="oj-set-row__control">
                            <SegmentedControl
                                aria-label="Buffer"
                                value={pending?.buffer ?? 'balanced'}
                                disabled={!audio || pending?.lowLatency}
                                options={BUFFER_OPTIONS.map((option) => ({ ...option }))}
                                onChange={(value) => pending && setStaged({ ...pending, buffer: value as BufferChoice })}
                            />
                        </div>
                    </div>

                    <div className="oj-set-row">
                        <div className="oj-set-row__text">
                            <span className="oj-set-row__label">Key velocity</span>
                            <span className="oj-set-row__desc">How hard the keys of the computer play.</span>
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

            {hasChanges && (
                <Button
                    variant="primary"
                    className="oj-aud-apply"
                    onClick={() => void apply()}
                    loading={changing === 'latency' || changing === 'rate'}
                    disabled={!live || changing !== null}
                >
                    {changing === 'latency' || changing === 'rate' ? 'Reopening…' : 'Apply — reopens the sound card briefly'}
                </Button>
            )}

            <LowLatencyGuide />
        </div>
    );
}
