import { useMemo, useRef, useState } from 'react';
import { Button, Callout, Chip, Field, Hint, Input, Modal, PanelHeader, ProgressBar, SegmentedControl, StatusPill, ValueScrubber } from '@openjammer/oj-ui';
import { toast } from 'sonner';
import { isTauri } from '../../ai/tauri';
import { useModalKeymap } from '../../keymap/useKeymap';
import type { Arrangement } from '../../song/types';
import { useProjectStore } from '../../store/projectStore';
import { assembleExportArgs, clipWarning, extensionFor, joinExportPath, peakWarning, safeExportFilename } from './exportSpec';
import { exportBrowser } from './browserExport';
import { exportNative, revealExport } from './nativeExport';
import { downloadRender, renderAskOf, renderCurrentSong, renderSongInPage, statsOf, whyNot } from './coreSongExport';
import { inDesktopCore, inWebCore, isCoreMode } from '../../core/coreSwitch';
import { downloadFile } from '../../core/web/webRender';
import { useCoreRuntime } from '../../core/coreRuntime';
import { tauriBridge } from '../../core/desktopBridge';
import { cancelRender, saveRenderOnDesktop, type Rendered } from '../../core/coreRender';
import type { BounceSpec, ExportBitDepth, ExportFormat, ExportProgress, ExportSampleRate, ExportStats } from './types';
import { arrangementLengthTicks, tickToSeconds, timebase } from '../../song/time';
import { HINTS } from '../../hints';
import './ExportDialog.css';

/**
 * Format and bit depth are two decisions, not one dropdown of five strings.
 * The browser tier can only write 24-bit WAV, so off the desktop both controls
 * are locked to what is actually true rather than offering a lie.
 */
const FORMATS: { value: ExportFormat; label: string }[] = [
    { value: 'wav', label: 'WAV' },
    { value: 'flac', label: 'FLAC' },
];

const BIT_DEPTHS: Record<ExportFormat, { value: ExportBitDepth; label: string }[]> = {
    wav: [
        { value: '16', label: '16-bit' },
        { value: '24', label: '24-bit' },
        { value: '32f', label: '32-bit float' },
    ],
    flac: [
        { value: '16', label: '16-bit' },
        { value: '24', label: '24-bit' },
    ],
};

const SAMPLE_RATES: { value: string; label: string }[] = [
    { value: '44100', label: '44.1 kHz' },
    { value: '48000', label: '48 kHz' },
    { value: '88200', label: '88.2 kHz' },
    { value: '96000', label: '96 kHz' },
];

interface Props {
    open: boolean;
    arrangement: Arrangement;
    onClose: () => void;
}

function formatDuration(frames: number, sampleRate: number): string {
    const seconds = frames / sampleRate;
    const minutes = Math.floor(seconds / 60);
    return `${minutes}:${(seconds - minutes * 60).toFixed(2).padStart(5, '0')}`;
}

function displayPeak(value: number): string {
    return Number.isFinite(value) ? `${value.toFixed(2)} dBFS` : '−∞ dBFS';
}

function formatPreflightDuration(seconds: number): string {
    const rounded = Math.max(0, Math.round(seconds));
    return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, '0')}`;
}

async function pickNativeDirectory(): Promise<string | null> {
    const tauri = (window as unknown as {
        __TAURI__?: { dialog?: { open?: (options: { directory: boolean; multiple: boolean; title: string }) => Promise<string | string[] | null> } };
    }).__TAURI__;
    const selected = await tauri?.dialog?.open?.({ directory: true, multiple: false, title: 'Choose an export folder' });
    const direct = Array.isArray(selected) ? selected[0] ?? null : selected ?? null;
    if (direct) return direct;
    // Existing project/library flows use the File System Access picker. Some native
    // webviews add an absolute `path` to its handle; standard browsers intentionally do not.
    if (window.showDirectoryPicker) {
        const handle = await window.showDirectoryPicker({ mode: 'readwrite', startIn: 'music' });
        return (handle as FileSystemDirectoryHandle & { path?: string }).path ?? null;
    }
    return null;
}

export function ExportDialog({ open, arrangement, onClose }: Props) {
    const native = isTauri();
    // On the core the engine renders the song, in the desktop app and in a
    // browser alike, so every format and bit depth it writes is offered; the
    // desktop app copies the file to where the person saves it, a browser
    // downloads it.
    const onCore = isCoreMode();
    const desktopCore = onCore && inDesktopCore();
    // A page that runs its own engine renders in a worker of its own, and downloads the file.
    const pageCore = onCore && inWebCore();
    const choices = native || onCore;
    const projectName = useProjectStore((state) => state.name);
    const [filename, setFilename] = useState(() => safeExportFilename(projectName ?? arrangement.name));
    const [format, setFormat] = useState<ExportFormat>('wav');
    const [bitDepth, setBitDepth] = useState<ExportBitDepth>('24');
    const [sampleRate, setSampleRate] = useState<ExportSampleRate>(48_000);
    const [tailMode, setTailMode] = useState<'auto' | 'fixed'>('auto');
    const [tailSeconds, setTailSeconds] = useState(2);
    const [destination, setDestination] = useState('');
    const [status, setStatus] = useState<'idle' | 'exporting' | 'done' | 'error' | 'cancelled'>('idle');
    // On the core: the render under way (its number once the engine took it),
    // what the engine said of it, and where its file went.
    const [renderId, setRenderId] = useState<number | null>(null);
    const [stopping, setStopping] = useState(false);
    /** In a page: stops the render under way in its worker. */
    const stopPage = useRef<(() => void) | null>(null);
    const [notes, setNotes] = useState<string[]>([]);
    const [secondsMade, setSecondsMade] = useState(0);
    const [rendered, setRendered] = useState<Rendered | null>(null);
    const [saved, setSaved] = useState<boolean | null>(null);
    const [delivery, setDelivery] = useState('');
    const [error, setError] = useState('');
    const [progress, setProgress] = useState(0);
    const [progressText, setProgressText] = useState('');
    const [stats, setStats] = useState<ExportStats | null>(null);
    useModalKeymap('export', open);

    const spec = useMemo<BounceSpec>(() => ({
        sampleRate,
        format,
        bitDepth,
        tail: tailMode === 'auto' ? { mode: 'auto' } : { mode: 'fixed', seconds: Math.max(0, tailSeconds) },
    }), [bitDepth, format, sampleRate, tailMode, tailSeconds]);
    const preflight = useMemo(() => {
        const lengthTicks = arrangementLengthTicks(arrangement);
        const seconds = tickToSeconds(arrangement, lengthTicks) + (tailMode === 'fixed' ? Math.max(0, tailSeconds) : 0);
        const bytesPerSample = spec.bitDepth === '16' ? 2 : 3;
        const megabytes = Math.max(1, Math.round(seconds * sampleRate * 2 * bytesPerSample / 1_000_000));
        return `${Math.ceil(lengthTicks / timebase(arrangement).ticksPerBar)} bars · ${formatPreflightDuration(seconds)} · ≈${megabytes} MB`;
    }, [arrangement, sampleRate, spec.bitDepth, tailMode, tailSeconds]);

    /** While a render is in flight every control is frozen — the file is being written. */
    // A save the person asked for again is part of the export it saves: nothing else starts meanwhile.
    const [saving, setSaving] = useState(false);
    /** Which export the dialog shows: a save of an earlier one that ends late changes nothing. */
    const exportRun = useRef(0);
    const busy = status === 'exporting' || saving;

    const close = () => {
        if (!busy) onClose();
    };

    const reportProgress = (next: ExportProgress) => {
        const ratio = next.totalBlocksEstimate > 0 ? next.blocksRendered / next.totalBlocksEstimate : 0;
        const percent = Math.round(Math.max(0, Math.min(1, ratio)) * 100);
        setProgress(percent);
        setProgressText(`Export ${percent}% complete`);
    };

    const chooseDestination = async () => {
        try {
            const path = await pickNativeDirectory();
            if (path) setDestination(path);
            else setError('This shell cannot return a folder path. Type the full destination folder below.');
        } catch (caught) {
            if (caught instanceof DOMException && caught.name === 'AbortError') return;
            setError(caught instanceof Error ? caught.message : String(caught));
        }
    };

    const saveOnDesktop = async (made: Rendered, fileName: string, run = exportRun.current) => {
        const bridge = tauriBridge();
        if (!bridge) {
            setSaved(false);
            setDelivery(`The desktop app did not answer. The file is kept beside the patch at ${made.path}`);
            return;
        }
        try {
            const to = await saveRenderOnDesktop(bridge.invoke, made, fileName);
            if (run !== exportRun.current) return;
            setStats(statsOf(made, to ?? made.path));
            setSaved(to !== null);
            setDelivery('');
            if (to) toast.success('Your song found its way onto the page.', { description: to });
        } catch (caught) {
            if (run !== exportRun.current) return;
            setStats(statsOf(made, made.path));
            setSaved(false);
            setDelivery(caught instanceof Error ? caught.message : String(caught));
        }
    };

    const startInPage = async (cleanName: string) => {
        const binding = useCoreRuntime.getState().binding;
        ++exportRun.current;
        setError('');
        setStats(null);
        setNotes([]);
        setRendered(null);
        setDelivery('');
        setSecondsMade(0);
        setProgress(0);
        setStatus('exporting');
        setProgressText('Export started');
        const fileName = `${cleanName}.${extensionFor(spec)}`;
        const outcome = await renderSongInPage(
            { idle: binding?.idle ? () => binding.idle() : undefined },
            renderAskOf(spec, cleanName),
            fileName,
            {
                onProgress: (fraction, seconds) => {
                    const percent = Math.round(fraction * 100);
                    setProgress(percent);
                    setSecondsMade(seconds);
                    setProgressText(`Export ${percent}% complete`);
                },
            },
            (cancel) => {
                stopPage.current = cancel;
                setRenderId(0);
            },
        );
        stopPage.current = null;
        setRenderId(null);
        setStopping(false);
        setNotes(outcome.notes);
        if (outcome.status !== 'rendered') {
            setError(whyNot(outcome));
            setStatus(outcome.status === 'cancelled' ? 'cancelled' : 'error');
            setProgressText(outcome.status === 'cancelled' ? 'Export stopped' : 'Export failed');
            return;
        }
        setRendered(outcome.rendered);
        setProgress(100);
        try {
            downloadFile(outcome.file, fileName);
            setStats(statsOf(outcome.rendered, fileName));
            toast.success('Your song found its way onto the page.', { description: `${fileName} downloaded` });
        } catch (caught) {
            setError(`The file was made, but the browser would not download it: ${caught instanceof Error ? caught.message : String(caught)}`);
            setStatus('error');
            setProgressText('Export failed');
            return;
        }
        setProgressText('Export complete');
        setStatus('done');
    };

    const startOnCore = async (cleanName: string) => {
        const binding = useCoreRuntime.getState().binding;
        const session = binding?.session;
        const run = ++exportRun.current;
        setError('');
        setStats(null);
        setNotes([]);
        setRendered(null);
        setSaved(null);
        setDelivery('');
        setSecondsMade(0);
        setProgress(0);
        if (!session) {
            setError('The page is not connected to the engine.');
            setStatus('error');
            return;
        }
        setStatus('exporting');
        setProgressText('Export started');
        const fileName = `${cleanName}.${extensionFor(spec)}`;
        // The edits already asked for reach the engine first: it renders the song it holds.
        const outcome = await renderCurrentSong({ session, idle: binding?.idle ? () => binding.idle() : undefined }, renderAskOf(spec, cleanName), {
            onStarted: setRenderId,
            onProgress: (fraction, seconds) => {
                const percent = Math.round(fraction * 100);
                setProgress(percent);
                setSecondsMade(seconds);
                setProgressText(`Export ${percent}% complete`);
            },
            onNote: (text) => setNotes((held) => [...held, text]),
        });
        setRenderId(null);
        setStopping(false);
        if (outcome.status !== 'rendered') {
            if (outcome.status === 'failed' || outcome.status === 'cancelled') setNotes(outcome.notes);
            setError(whyNot(outcome));
            setStatus(outcome.status === 'cancelled' ? 'cancelled' : 'error');
            setProgressText(outcome.status === 'cancelled' ? 'Export stopped' : 'Export failed');
            return;
        }
        const made = outcome.rendered;
        setRendered(made);
        setProgress(100);
        if (desktopCore) {
            setProgressText('Choose where to save the file');
            setStats(statsOf(made, made.path));
            await saveOnDesktop(made, fileName, run);
        } else {
            setProgressText('Downloading the file');
            const why = await downloadRender(session, made, fileName);
            setStats(statsOf(made, why ? made.path : fileName));
            setDelivery(why ?? '');
            if (!why) toast.success('Your song found its way onto the page.', { description: `${fileName} downloaded` });
        }
        setProgressText('Export complete');
        setStatus('done');
    };

    const stopOnCore = async () => {
        if (pageCore) {
            setStopping(true);
            stopPage.current?.();
            return;
        }
        const session = useCoreRuntime.getState().binding?.session;
        if (!session || renderId === null) return;
        setStopping(true);
        const answer = await cancelRender(session);
        // Already ended: its own news says how.
        if (!answer.ok) setStopping(false);
    };

    const start = async () => {
        const cleanName = safeExportFilename(filename);
        if (pageCore) {
            await startInPage(cleanName);
            return;
        }
        if (onCore) {
            await startOnCore(cleanName);
            return;
        }
        if (native && !destination.trim()) {
            setError('Choose a folder, or type its full path.');
            setStatus('error');
            return;
        }
        setStatus('exporting');
        setError('');
        setStats(null);
        setProgress(0);
        setProgressText('Export started');
        try {
            let result: ExportStats;
            if (native) {
                const outPath = joinExportPath(destination.trim(), cleanName, spec);
                const args = assembleExportArgs(arrangement, spec, outPath, 'native');
                result = await exportNative(args, reportProgress);
            } else {
                result = await exportBrowser(arrangement, spec, cleanName, reportProgress);
            }
            setProgress(100);
            setProgressText('Export complete');
            setStats(result);
            setStatus('done');
            toast.success('Your song found its way onto the page.', { description: native ? result.path : `${cleanName}.wav downloaded` });
        } catch (caught) {
            const message = caught instanceof Error ? caught.message : String(caught);
            setError(message);
            setStatus('error');
            setProgressText('Export failed');
        }
    };

    return (
        <Modal open={open} onClose={close} closeOnScrim={!busy} ariaLabel="Export song" align="top" size="md">
            <PanelHeader title="Export song" onClose={busy ? undefined : close} />
            <div className="export-dialog">
                <p className="export-dialog__intro">Make a finished audio file from this arrangement.</p>
                <div className="export-dialog__form">
                    <Field className="export-dialog__wide" label="Filename" htmlFor="export-filename">
                        <Input id="export-filename" value={filename} onChange={(event) => setFilename(event.target.value)} disabled={busy} />
                    </Field>

                    {/* Off the desktop there is no choice to make, so the value is
                        STATED rather than shown as a greyed-out control you cannot
                        read the selection off. */}
                    <Field label="Format" description={choices ? undefined : 'FLAC is desktop only'}>
                        {/* What streaming services want is advice: it lives in the format's hint. */}
                        <Hint {...HINTS.exportFormat} describe={false}>
                        <span className="export-dialog__format">
                        {choices ? (
                            <SegmentedControl
                                aria-label="Export format"
                                value={format}
                                disabled={busy}
                                options={FORMATS}
                                onChange={(next) => {
                                    setFormat(next);
                                    // FLAC has no 32-bit float — keep the pair legal.
                                    if (next === 'flac' && bitDepth === '32f') setBitDepth('24');
                                }}
                            />
                        ) : (
                            <span className="export-dialog__fixed" aria-label="Export format">
                                <Chip>WAV</Chip>
                            </span>
                        )}
                        </span>
                        </Hint>
                    </Field>

                    <Field label="Bit depth" description={choices ? undefined : 'The browser writes 24-bit'}>
                        {choices ? (
                            <SegmentedControl
                                aria-label="Bit depth"
                                value={bitDepth}
                                disabled={busy}
                                options={BIT_DEPTHS[format]}
                                onChange={setBitDepth}
                            />
                        ) : (
                            <span className="export-dialog__fixed" aria-label="Bit depth">
                                <Chip>24-bit</Chip>
                            </span>
                        )}
                    </Field>

                    <Field className="export-dialog__wide" label="Sample rate">
                        <SegmentedControl
                            aria-label="Sample rate"
                            value={String(sampleRate)}
                            disabled={busy}
                            options={SAMPLE_RATES}
                            onChange={(next) => setSampleRate(Number(next) as ExportSampleRate)}
                        />
                    </Field>

                    <Field className="export-dialog__wide" label="Tail" description="How much of the ring-out to keep after the last note.">
                        <div className="export-dialog__tail">
                            <SegmentedControl
                                aria-label="Export tail"
                                value={tailMode}
                                disabled={busy}
                                onChange={setTailMode}
                                options={[{ value: 'auto', label: 'Auto — listen for the ring-out' }, { value: 'fixed', label: 'Fixed' }]}
                            />
                            {tailMode === 'fixed' && (
                                <ValueScrubber
                                    label="Length"
                                    value={tailSeconds}
                                    display={`${tailSeconds.toFixed(1)} s`}
                                    disabled={busy}
                                    onCommit={(next) => setTailSeconds(Math.max(0, next))}
                                    onWheel={(event) => {
                                        if (busy) return;
                                        event.preventDefault();
                                        setTailSeconds((current) => Math.max(0, Number((current + (event.deltaY < 0 ? 0.1 : -0.1)).toFixed(1))));
                                    }}
                                />
                            )}
                        </div>
                    </Field>

                    {desktopCore ? (
                        <p className="export-dialog__destination-note export-dialog__wide">Destination: you choose where to save the file once it is made.</p>
                    ) : native && !onCore ? (
                        // Field stamps its id onto its ONE child, so the input is that
                        // child and the Choose button sits beside the Field: wrapped
                        // together, the wrapper took the id and the label pointed at it.
                        <div className="export-dialog__wide export-dialog__destination">
                            <Field label="Destination folder" htmlFor="export-destination">
                                <Input mono id="export-destination" value={destination} placeholder="Choose a folder or type its full path" onChange={(event) => setDestination(event.target.value)} disabled={busy} />
                            </Field>
                            <Button type="button" disabled={busy} onClick={() => void chooseDestination()}>Choose…</Button>
                        </div>
                    ) : <p className="export-dialog__destination-note export-dialog__wide">Destination: your browser’s Downloads folder.</p>}
                </div>

                <div className="export-dialog__preflight" aria-label="Estimated export size">
                    <Chip>{preflight}</Chip>
                </div>
                {!native && !onCore && <Callout variant="info" title="Browser export">24-bit WAV, faster than real time. FLAC and 16-bit: desktop app.</Callout>}

                {status === 'exporting' && !onCore && (
                    <div className="export-dialog__progress">
                        <ProgressBar value={progress} max={100} aria-label="Song export progress" />
                        <p className="export-dialog__progress-line">Writing the song… <span className="export-dialog__mono">{progress}%</span></p>
                        <p className="export-dialog__cancel-note">Can’t be cancelled: open until the file is done.</p>
                    </div>
                )}
                {status === 'exporting' && onCore && (
                    <div className="export-dialog__progress">
                        <ProgressBar value={progress} max={100} aria-label="Song export progress" />
                        <div className="export-dialog__progress-row">
                            <p className="export-dialog__progress-line">
                                {rendered ? (desktopCore ? 'Saving the file…' : 'Downloading the file…') : stopping ? 'Stopping…' : 'The engine is writing the song…'}{' '}
                                <span className="export-dialog__mono">{progress}%</span>
                                {!rendered && secondsMade > 0 && <>{'\u00a0·\u00a0'}<span className="export-dialog__mono">{formatPreflightDuration(secondsMade)} made</span></>}
                            </p>
                            {!rendered && (
                                <Button variant="ghost" onClick={() => void stopOnCore()} disabled={renderId === null || stopping}>Stop export</Button>
                            )}
                        </div>
                        <p className="export-dialog__cancel-note">The song plays on while it is written.</p>
                    </div>
                )}
                <div className="sr-only" aria-live="polite">{progressText}</div>
                {status === 'error' && <Callout variant="danger" title="Export stopped">{error}</Callout>}
                {status === 'cancelled' && <Callout variant="info" title="Export stopped">{error} Nothing was saved.</Callout>}
                {notes.length > 0 && (
                    <Callout variant="info" title="From the engine" aria-label="Notes from the engine">
                        <ul className="export-dialog__notes">
                            {notes.map((note, index) => <li key={index}>{note}</li>)}
                        </ul>
                    </Callout>
                )}
                {stats && (
                    <Callout
                        className="export-stats"
                        variant={clipWarning(stats.clippedSampleCount) ? 'danger' : peakWarning(stats.maxSamplePeakDbfs) ? 'warning' : 'success'}
                        title={clipWarning(stats.clippedSampleCount) ? 'Exported, but it clipped' : 'Exported'}
                        aria-label="Export statistics"
                    >
                        <div className="export-stats__grid">
                            <div className="export-stats__cell">
                                <span>Duration</span>
                                <strong className="export-dialog__mono">{formatDuration(stats.frames, stats.sampleRate)}</strong>
                            </div>
                            <div className="export-stats__cell">
                                <span>Peak (dBFS proxy)</span>
                                <StatusPill
                                    status={peakWarning(stats.maxSamplePeakDbfs) ? 'warn' : 'ok'}
                                    className="export-dialog__mono export-stats__value"
                                >
                                    {displayPeak(stats.maxSamplePeakDbfs)}
                                </StatusPill>
                            </div>
                            <div className="export-stats__cell">
                                <span>Clipped samples</span>
                                <StatusPill
                                    status={clipWarning(stats.clippedSampleCount) ? 'bad' : 'ok'}
                                    className="export-dialog__mono export-stats__value"
                                >
                                    {stats.clippedSampleCount.toLocaleString()}
                                </StatusPill>
                            </div>
                        </div>
                        {clipWarning(stats.clippedSampleCount) && <p className="export-stats__hint">A few samples hit the ceiling. Lower the master fader and try once more.</p>}
                        {onCore && saved === false && <p className="export-stats__hint">Not saved yet. The file is kept beside the patch at:</p>}
                        {delivery && <p className="export-stats__hint">{delivery}</p>}
                        <p className="export-stats__path">{stats.path}</p>
                        <div className="export-stats__actions">
                            {native && !onCore && <Button onClick={() => void revealExport(stats.path)}>Reveal file</Button>}
                            {desktopCore && saved === false && rendered && (
                                <Button
                                    disabled={saving}
                                    onClick={() => {
                                        setSaving(true);
                                        void saveOnDesktop(rendered, `${safeExportFilename(filename)}.${rendered.format === 'flac' ? 'flac' : 'wav'}`).finally(() => setSaving(false));
                                    }}
                                >
                                    Save as…
                                </Button>
                            )}
                            <Button variant="ghost" onClick={() => setStats(null)}>Dismiss results</Button>
                        </div>
                    </Callout>
                )}
                <div className="export-dialog__actions">
                    <Button variant="ghost" onClick={close} disabled={busy}>{stats ? 'Close' : 'Not now'}</Button>
                    <Button variant="primary" loading={busy && !onCore} onClick={() => void start()} disabled={busy || !filename.trim()}>{busy ? 'Exporting…' : 'Export song'}</Button>
                </div>
            </div>
        </Modal>
    );
}
