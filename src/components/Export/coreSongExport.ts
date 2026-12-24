/**
 * Export on the core: the dialog's settings as the engine's `render song`
 * request, its answer as the dialog's report, and the file delivered: in a
 * browser its bytes are fetched and downloaded; the desktop app copies it from
 * the path the engine gives (`saveRenderOnDesktop`). The agent's `export_song`
 * goes through {@link exportForAgentOnCore}.
 */

import type { CoreSession } from '../../core/CoreSession';
import { compare } from '../../core/compare';
import { fetchRender, renderSong, type RenderAsk, type Rendered, type RenderFollow, type RenderOutcome } from '../../core/coreRender';
import { songEditsSent } from '../../core/coreSongQueue';
import { downloadFile, renderInPage, type PageOutcome } from '../../core/web/webRender';
import { extensionFor } from './exportSpec';
import { fileLoudness } from './fileLoudness';
import type { BounceSpec, ExportStats } from './types';

/** The request for a song exported with these settings. */
export function renderAskOf(spec: BounceSpec, name: string): RenderAsk {
    return {
        length: 'song',
        tail: spec.tail.mode === 'auto' ? 'auto' : Math.max(0, spec.tail.seconds),
        rate: spec.sampleRate,
        bits: spec.bitDepth,
        format: spec.format,
        name: `${name}.${extensionFor(spec)}`,
    };
}

/** The report the dialog shows for a render, the file being at `path`. */
export function statsOf(rendered: Rendered, path: string): ExportStats {
    return {
        path,
        // The engine says -200 dB for silence.
        maxSamplePeakDbfs: rendered.peakDb <= -200 ? Number.NEGATIVE_INFINITY : rendered.peakDb,
        clippedSampleCount: rendered.clipped,
        frames: rendered.frames,
        sampleRate: rendered.rate,
        channels: rendered.channels,
    };
}

/** What an export needs of the page's line to the engine: the session, and (the graph binding's) wait for edits asked. */
export interface ExportLine {
    session: CoreSession;
    /** Resolves once every graph edit asked so far is answered. */
    idle?: () => Promise<void>;
}

/**
 * Render the song as the page shows it: first wait until the graph edits and
 * the song edits already asked for have reached the engine (the engine renders
 * the song it holds when asked), then ask for the render. When the engine
 * refused one of those edits the song it holds is not the one shown, so
 * nothing is rendered and the outcome says why. A finished song that is
 * compared with is put aside first: the file is of the own one.
 */
export async function renderCurrentSong(line: ExportLine, ask: RenderAsk, follow?: RenderFollow): Promise<RenderOutcome> {
    await compare(false);
    const [, refused] = await Promise.all([line.idle?.(), songEditsSent()]);
    if (refused.length) {
        return { status: 'failed', why: `The song was not exported: the engine refused an edit that was on its way, so it does not hold the song shown. ${refused.join(' ')}`, notes: [] };
    }
    return renderSong(line.session, ask, follow);
}

/**
 * In a page that runs its own engine (`?core=web`): render what it plays in a
 * worker of its own, once the edits asked for have reached the engine, as
 * {@link renderCurrentSong} waits. `started` hands over the way to stop it.
 */
export async function renderSongInPage(line: Pick<ExportLine, 'idle'>, ask: RenderAsk, fileName: string, follow: RenderFollow, started: (cancel: () => void) => void): Promise<PageOutcome> {
    await compare(false);
    const [, refused] = await Promise.all([line.idle?.(), songEditsSent()]);
    if (refused.length) {
        return { status: 'failed', why: `The song was not exported: the engine refused an edit that was on its way, so it does not hold the song shown. ${refused.join(' ')}`, notes: [] };
    }
    const render = renderInPage(ask, fileName, follow);
    started(render.cancel);
    return render.done;
}

/** Download a render in a browser. Resolves to null once it is downloaded, or why not. */
export async function downloadRender(session: CoreSession, rendered: Rendered, fileName: string): Promise<string | null> {
    const file = await fileOf(session, rendered);
    if (typeof file === 'string') return file;
    downloadFile(file, fileName);
    return null;
}

/** The bytes of a render the engine keeps, as a file, or why it cannot be had. */
export async function fileOf(session: CoreSession, rendered: Rendered): Promise<Blob | string> {
    const bytes = await fetchRender(session, rendered);
    if (typeof bytes === 'string') return bytes;
    return new Blob([bytes.slice().buffer], { type: rendered.format === 'flac' ? 'audio/flac' : 'audio/wav' });
}

/** Why a render did not give a file, as the person reads it. */
export function whyNot(outcome: Exclude<RenderOutcome, { status: 'rendered' }>): string {
    switch (outcome.status) {
        case 'failed':
            return outcome.why;
        case 'cancelled':
            return 'The export was stopped.';
        default:
            return outcome.reasons.join('; ');
    }
}

/**
 * The agent's `export_song`: the same request as the dialog. With an engine on
 * this computer the file is left in the patch's folder of stored bytes (the
 * engine writes nowhere else). A page that runs its own engine (`inPage`) hands
 * it to the person as a download, as the dialog does. Resolves to the report,
 * how loud the song is in LUFS (`null` when that is not known) and the engine's
 * notes, or throws why not.
 */
export async function exportForAgentOnCore(
    line: ExportLine,
    spec: BounceSpec,
    name: string,
    follow: RenderFollow = {},
    inPage = false,
): Promise<ExportStats & { lufs: number | null; constant: string; notes: string[] }> {
    const ask = renderAskOf(spec, name);
    if (inPage) {
        const outcome = await renderSongInPage(line, ask, ask.name!, follow, () => {});
        if (outcome.status !== 'rendered') throw new Error(whyNot(outcome));
        downloadFile(outcome.file, ask.name!);
        const lufs = await fileLoudness(await outcome.file.arrayBuffer(), outcome.rendered);
        return { ...statsOf(outcome.rendered, ask.name!), lufs, constant: outcome.rendered.constant, notes: outcome.notes };
    }
    const outcome = await renderCurrentSong(line, ask, follow);
    if (outcome.status !== 'rendered') throw new Error(whyNot(outcome));
    const bytes = await fetchRender(line.session, outcome.rendered);
    const lufs = typeof bytes === 'string' ? null : await fileLoudness(bytes.slice().buffer, outcome.rendered);
    return { ...statsOf(outcome.rendered, outcome.rendered.path), lufs, constant: outcome.rendered.constant, notes: outcome.notes };
}
