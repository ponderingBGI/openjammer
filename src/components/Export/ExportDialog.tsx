import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Callout, Chip, Field, Hint, Input, PanelHeader, ProgressBar, SegmentedControl, StatusPill, ValueScrubber, type SegmentedOption } from '@openjammer/oj-ui';
import { toast } from 'sonner';
import { Beside } from '../Beside/Beside';
import type { Arrangement } from '../../song/types';
import { exportName } from './projectName';
import { clipWarning, extensionFor, peakWarning, safeExportFilename } from './exportSpec';
import { downloadRender, fileOf, renderAskOf, renderCurrentSong, renderSongInPage, statsOf, whyNot } from './coreSongExport';
import { fileLoudness } from './fileLoudness';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { downloadFile } from '../../core/web/webRender';
import { useCoreRuntime } from '../../core/coreRuntime';
import { tauriBridge } from '../../core/desktopBridge';
import { cancelRender, savePackedOnDesktop, saveRenderOnDesktop, saveRendersOnDesktop, type RenderAsk, type Rendered, type RenderFollow, type RenderOutcome } from '../../core/coreRender';
import type { CoreSession } from '../../core/CoreSession';
import { midiOf, projectOf, type Handed, type Kept } from './otherPrograms';
import { renderTracks, tracksToExport, zipOf, type ExportedFile, type Made } from './trackFiles';
import type { BounceSpec, ExportBitDepth, ExportFormat, ExportSampleRate, ExportStats } from './types';
import { arrangementLengthTicks, barOf, tickToSeconds, timebase } from '../../song/time';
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

type Files = 'song' | 'tracks' | 'project';
const FILES: SegmentedOption<Files>[] = [
    { value: 'song', label: 'The song' },
    { value: 'tracks', label: 'Each track', hint: HINTS.exportTracks },
    { value: 'project', label: 'Other program', hint: HINTS.exportProject },
];

/** What an export hands over: one file, a folder of them, or a DAWproject, which is a zip of them. */
interface Parcel {
    kind: Files;
    files: Handed[];
    song: Rendered;
}
const parcelName = ({ kind, song }: Pick<Parcel, 'kind' | 'song'>, cleanName: string): string =>
    kind === 'tracks' ? cleanName : `${cleanName}.${kind === 'project' ? 'dawproject' : song.format === 'flac' ? 'flac' : 'wav'}`;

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

export function ExportDialog({ open, arrangement, onClose }: Props) {
    // The engine renders the song, in the desktop app and in a browser alike,
    // so every format and bit depth it writes is offered; the desktop app
    // copies the file to where the person saves it, a browser downloads it.
    const desktopCore = inDesktopCore();
    // A page that runs its own engine renders in a worker of its own, and downloads the file.
    const pageCore = inWebCore();
    const [filename, setFilename] = useState(() => safeExportFilename(exportName(arrangement.name)));
    const [files, setFiles] = useState<Files>('song');
    const [format, setFormat] = useState<ExportFormat>('wav');
    const [bitDepth, setBitDepth] = useState<ExportBitDepth>('24');
    const [sampleRate, setSampleRate] = useState<ExportSampleRate>(48_000);
    const [tailMode, setTailMode] = useState<'auto' | 'fixed'>('auto');
    const [tailSeconds, setTailSeconds] = useState(2);
    const [status, setStatus] = useState<'idle' | 'exporting' | 'done' | 'error' | 'cancelled'>('idle');
    // The render under way (its number once the engine took it),
    // what the engine said of it, and where its file went.
    const [renderId, setRenderId] = useState<number | null>(null);
    const [stopping, setStopping] = useState(false);
    /** In a page: stops the render under way in its worker. */
    const stopPage = useRef<(() => void) | null>(null);
    /** Stop was pressed: between two files there is no render to stop. */
    const stopAsked = useRef(false);
    const [notes, setNotes] = useState<string[]>([]);
    const [secondsMade, setSecondsMade] = useState(0);
    const [rendered, setRendered] = useState<ExportedFile | null>(null);
    /** What the last export made, to be saved again. */
    const [parcel, setParcel] = useState<Parcel | null>(null);
    const [saved, setSaved] = useState<boolean | null>(null);
    const [delivery, setDelivery] = useState('');
    const [error, setError] = useState('');
    const [progress, setProgress] = useState(0);
    const [progressText, setProgressText] = useState('');
    const [stats, setStats] = useState<ExportStats | null>(null);
    /** How it ended is brought into sight: the form above it may fill the panel. */
    const news = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (status !== 'idle' && status !== 'exporting') news.current?.scrollIntoView?.({ block: 'nearest' });
    }, [status]);

    /** How loud the song that was written is, once it has been listened through. */
    const [loud, setLoud] = useState<{ of: ExportedFile; lufs: number | null } | null>(null);
    // Its bytes are asked for once it is saved, so that nothing holds that up.
    const song = status === 'done' ? rendered : null;
    useEffect(() => {
        if (!song) return;
        let gone = false;
        void (async () => {
            const session = useCoreRuntime.getState().binding?.session;
            const file = song.made.file ?? (session && (await fileOf(session, song.made.rendered)));
            const lufs = file instanceof Blob ? await fileLoudness(await file.arrayBuffer(), song.made.rendered) : null;
            if (!gone) setLoud({ of: song, lufs });
        })();
        return () => { gone = true; };
    }, [song]);

    const spec = useMemo<BounceSpec>(() => ({
        sampleRate,
        format,
        bitDepth,
        tail: tailMode === 'auto' ? { mode: 'auto' } : { mode: 'fixed', seconds: Math.max(0, tailSeconds) },
    }), [bitDepth, format, sampleRate, tailMode, tailSeconds]);
    const trackCount = useMemo(() => (files === 'song' ? 0 : tracksToExport(arrangement).length), [arrangement, files]);
    const preflight = useMemo(() => {
        const lengthTicks = arrangementLengthTicks(arrangement);
        const seconds = tickToSeconds(arrangement, lengthTicks) + (tailMode === 'fixed' ? Math.max(0, tailSeconds) : 0);
        const bytesPerSample = spec.bitDepth === '16' ? 2 : 3;
        const sources = Object.values(arrangement.sources ?? {});
        // A project has the sounds its clips play too, and the song only as its tracks.
        const sounds = files === 'project' ? sources.reduce((sum, one) => sum + (one.kind === 'audio' ? one.frames * one.channels * 3 : 0), 0) : 0;
        const renders = files === 'project' ? trackCount : 1 + trackCount;
        const megabytes = Math.max(1, Math.round((seconds * sampleRate * 2 * bytesPerSample * renders + sounds) / 1_000_000));
        const midi = files === 'tracks' && sources.some(({ kind }) => kind === 'midi') ? 1 : 0;
        const bars = barOf(timebase(arrangement), lengthTicks - 1);
        return [`${bars} ${bars === 1 ? 'bar' : 'bars'}`, formatPreflightDuration(seconds), ...(files === 'tracks' ? [`${renders + midi} files`] : []), `≈${megabytes} MB`].join(' · ');
    }, [arrangement, files, sampleRate, spec.bitDepth, tailMode, tailSeconds, trackCount]);

    /** While a render is in flight every control is frozen — the file is being written. */
    // A save the person asked for again is part of the export it saves: nothing else starts meanwhile.
    const [saving, setSaving] = useState(false);
    /** Which export the dialog shows: a save of an earlier one that ends late changes nothing. */
    const exportRun = useRef(0);
    const busy = status === 'exporting' || saving;

    const close = () => {
        if (!busy) onClose();
    };

    /** Save what was made to where the person says: a file, or a folder `name` of them. */
    const saveOnDesktop = async (made: Parcel, name: string, run = exportRun.current) => {
        const { song } = made;
        const bridge = tauriBridge();
        if (!bridge) {
            setSaved(false);
            setDelivery(`The desktop app did not answer. The file is kept beside the patch at ${song.path}`);
            return;
        }
        try {
            const to = made.kind === 'song'
                ? await saveRenderOnDesktop(bridge.invoke, song, name)
                : await (made.kind === 'project' ? savePackedOnDesktop : saveRendersOnDesktop)(bridge.invoke, made.files, name);
            if (run !== exportRun.current) return;
            setStats(statsOf(song, to ?? song.path));
            setSaved(to !== null);
            setDelivery('');
            if (to) toast.success(name, { description: to });
        } catch (caught) {
            if (run !== exportRun.current) return;
            setStats(statsOf(song, song.path));
            setSaved(false);
            setDelivery(caught instanceof Error ? caught.message : String(caught));
        }
    };

    /** The dialog as an export begins. */
    const begin = (): number => {
        stopAsked.current = false;
        setError('');
        setStats(null);
        setNotes([]);
        setRendered(null);
        setParcel(null);
        setSaved(null);
        setDelivery('');
        setSecondsMade(0);
        setProgress(0);
        setStatus('exporting');
        setProgressText('Export started');
        return ++exportRun.current;
    };
    const follow: Pick<RenderFollow, 'onProgress'> = {
        onProgress: (fraction, seconds) => {
            const percent = Math.round(fraction * 100);
            setProgress(percent);
            setSecondsMade(seconds);
            setProgressText(`Export ${percent}% complete`);
        },
    };
    /** Render what was chosen, one file after the other: all of them, the song first, or null with why not shown. */
    const renderAll = async (
        cleanName: string,
        one: (ask: RenderAsk, fileName: string, follow: RenderFollow) => Promise<Made | RenderOutcome>,
    ): Promise<ExportedFile[] | null> => {
        const render: typeof one = async (ask, fileName, news) => (stopAsked.current ? { status: 'cancelled', notes: [] } : one(ask, fileName, news));
        const ask = renderAskOf(spec, cleanName);
        const fileName = `${cleanName}.${extensionFor(spec)}`;
        const outcome = files === 'song' ? await render(ask, fileName, follow) : await renderTracks(arrangement, ask, fileName, render, follow);
        stopPage.current = null;
        setRenderId(null);
        setStopping(false);
        if ('notes' in outcome) setNotes(outcome.notes);
        if (outcome.status !== 'rendered') {
            setError(whyNot(outcome));
            setStatus(outcome.status === 'cancelled' ? 'cancelled' : 'error');
            setProgressText(outcome.status === 'cancelled' ? 'Export stopped' : 'Export failed');
            return null;
        }
        const made = 'tracks' in outcome ? [outcome.song, ...outcome.tracks] : [{ fileName, made: outcome }];
        setRendered(made[0]!);
        setProgress(100);
        return made;
    };
    /** What was rendered, with what goes beside it. `keep` says what a file is at hand as, and `beside` that those kept with the patch can be copied. */
    const pack = async (made: readonly ExportedFile[], cleanName: string, session: CoreSession | undefined, keep: (one: ExportedFile) => Kept | Promise<Kept>, beside?: Rendered): Promise<Parcel> => {
        const song = made[0]!.made.rendered;
        const held: Array<ExportedFile & { file: Kept }> = [];
        for (const one of files === 'project' ? made.slice(1) : made) held.push({ ...one, file: await keep(one) });
        if (files === 'project') {
            if (!session) throw new Error('The page is not connected to the engine.');
            const { files: inside, missing } = await projectOf(arrangement, session, held.map(({ trackId, made: { rendered }, file }) => ({ trackId: trackId!, rendered, file })), beside);
            if (missing.length) setNotes((all) => [...all, `The project is without the sound of ${missing.join(', ')}, which is not here. The tracks have it.`]);
            return { kind: files, files: inside, song };
        }
        const midi = files === 'tracks' ? midiOf(arrangement, session) : undefined;
        return { kind: files, files: [...held, ...(midi ? [{ fileName: `${cleanName}.mid`, file: midi }] : [])], song };
    };
    /** Hand it to the person as one download, and say its name. */
    const download = async (made: Parcel, cleanName: string): Promise<string> => {
        const blobs = made.files.map(({ fileName, file }) => ({ fileName, file: file as Blob }));
        const name = made.kind === 'tracks' ? `${cleanName}.zip` : parcelName(made, cleanName);
        // A browser that is told it is a zip may name it one.
        const file = made.kind === 'song' ? blobs[0]!.file : made.kind === 'tracks' ? await zipOf(cleanName, blobs) : new Blob([await zipOf('', blobs)], { type: 'application/octet-stream' });
        downloadFile(file, name);
        toast.success(name);
        return name;
    };

    const startInPage = async (cleanName: string) => {
        const binding = useCoreRuntime.getState().binding;
        begin();
        const made = await renderAll(cleanName, (ask, fileName, news) => renderSongInPage(
            { idle: binding?.idle ? () => binding.idle() : undefined }, ask, fileName, news,
            (cancel) => {
                stopPage.current = cancel;
                setRenderId(0);
            },
        ));
        if (!made) return;
        try {
            const packed = await pack(made, cleanName, binding?.session, ({ made: { file } }) => file!);
            setStats(statsOf(packed.song, await download(packed, cleanName)));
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
        const run = begin();
        if (!session) {
            setError('The page is not connected to the engine.');
            setStatus('error');
            return;
        }
        // The edits already asked for reach the engine first: it renders the song it holds.
        const made = await renderAll(cleanName, (ask, _, news) => renderCurrentSong({ session, idle: binding?.idle ? () => binding.idle() : undefined }, ask, {
            ...news,
            onStarted: setRenderId,
            onNote: (text) => setNotes((held) => (held.includes(text) ? held : [...held, text])),
        }));
        if (!made) return;
        const song = made[0]!.made.rendered;
        if (desktopCore) {
            setProgressText('Choose where to save the file');
            setStats(statsOf(song, song.path));
            const packed = await pack(made, cleanName, session, ({ made: { rendered } }) => rendered.path, song);
            setParcel(packed);
            await saveOnDesktop(packed, parcelName(packed, cleanName), run);
        } else {
            setProgressText('Downloading the file');
            let why: string | null = null;
            let name = made[0]!.fileName;
            try {
                if (files === 'song') {
                    why = await downloadRender(session, song, name);
                    if (!why) toast.success(name);
                } else {
                    name = await download(await pack(made, cleanName, session, async ({ made: { rendered } }) => {
                        const file = await fileOf(session, rendered);
                        if (typeof file === 'string') throw new Error(file);
                        return file;
                    }), cleanName);
                }
            } catch (caught) {
                why = caught instanceof Error ? caught.message : String(caught);
            }
            setStats(statsOf(song, why ? song.path : name));
            setDelivery(why ?? '');
        }
        setProgressText('Export complete');
        setStatus('done');
    };

    const stopOnCore = async () => {
        stopAsked.current = true;
        if (pageCore) {
            setStopping(true);
            stopPage.current?.();
            return;
        }
        const session = useCoreRuntime.getState().binding?.session;
        if (!session || renderId === null) return;
        setStopping(true);
        const answer = await cancelRender(session);
        // Already ended: its own news says how, and no file is begun after it.
        if (!answer.ok && files === 'song') setStopping(false);
    };

    const start = async () => {
        const cleanName = safeExportFilename(filename);
        if (pageCore) {
            await startInPage(cleanName);
            return;
        }
        await startOnCore(cleanName);
    };

    if (!open) return null;
    return (
        <Beside label="Export song as" size="form" onClose={close}>
            <PanelHeader title="Export song as" onClose={busy ? undefined : close} />
            <div className="export-dialog oj-beside__body oj-scroll">
                <div className="export-dialog__form">
                    <Field label="Filename" htmlFor="export-filename">
                        <Input id="export-filename" value={filename} onChange={(event) => setFilename(event.target.value)} disabled={busy} />
                    </Field>

                    <Field label="Files">
                        <SegmentedControl aria-label="Files to export" value={files} disabled={busy} options={FILES} onChange={(next) => {
                            setFiles(next);
                            // Every program that reads a DAWproject reads WAV in it.
                            if (next === 'project') setFormat('wav');
                        }} />
                    </Field>

                    <Field label="Format">
                        {/* What streaming services want is advice: it lives in the format's hint. */}
                        <Hint {...HINTS.exportFormat} describe={false}>
                        <span className="export-dialog__format">
                        <SegmentedControl
                            aria-label="Export format"
                            value={format}
                            disabled={busy}
                            options={files === 'project' ? FORMATS.slice(0, 1) : FORMATS}
                            onChange={(next) => {
                                setFormat(next);
                                // FLAC has no 32-bit float — keep the pair legal.
                                if (next === 'flac' && bitDepth === '32f') setBitDepth('24');
                            }}
                        />
                        </span>
                        </Hint>
                    </Field>

                    <Field label="Bit depth">
                        <SegmentedControl
                            aria-label="Bit depth"
                            value={bitDepth}
                            disabled={busy}
                            options={BIT_DEPTHS[format]}
                            onChange={setBitDepth}
                        />
                    </Field>

                    <Field label="Sample rate">
                        <SegmentedControl
                            aria-label="Sample rate"
                            value={String(sampleRate)}
                            disabled={busy}
                            options={SAMPLE_RATES}
                            onChange={(next) => setSampleRate(Number(next) as ExportSampleRate)}
                        />
                    </Field>

                    <Field label="Tail">
                        <div className="export-dialog__tail">
                            <SegmentedControl
                                aria-label="Export tail"
                                value={tailMode}
                                disabled={busy}
                                onChange={setTailMode}
                                options={[{ value: 'auto', label: 'Until it rings out' }, { value: 'fixed', label: 'Fixed' }]}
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

                </div>

                <div className="export-dialog__preflight" aria-label="Estimated export size">
                    <Chip>{preflight}</Chip>
                </div>

                <div className="sr-only" aria-live="polite">{progressText}</div>
                <div ref={news} className="export-dialog__news">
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
                                {(!song || loud?.of !== song || loud.lufs !== null) && (
                                    <div className="export-stats__cell">
                                        <span>Loudness</span>
                                        <strong className="export-dialog__mono">{song && loud?.of === song && loud.lufs !== null ? `${loud.lufs.toFixed(1)} LUFS` : '…'}</strong>
                                    </div>
                                )}
                                <div className="export-stats__cell">
                                    <span>Peak</span>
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
                            {saved === false && <p className="export-stats__hint">Not saved yet. The file is kept beside the patch at:</p>}
                            {delivery && <p className="export-stats__hint">{delivery}</p>}
                            <p className="export-stats__path">{stats.path}</p>
                            {desktopCore && saved === false && parcel && (
                                <Button
                                    disabled={saving}
                                    onClick={() => {
                                        setSaving(true);
                                        void saveOnDesktop(parcel, parcelName(parcel, safeExportFilename(filename))).finally(() => setSaving(false));
                                    }}
                                >
                                    Save as…
                                </Button>
                            )}
                        </Callout>
                    )}
                </div>
            </div>
            <footer className="export-dialog__foot">
                {status === 'exporting' && (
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
                    </div>
                )}
                <Button variant="primary" onClick={() => void start()} disabled={busy || !filename.trim()}>{busy ? 'Exporting…' : 'Export song'}</Button>
            </footer>
        </Beside>
    );
}
