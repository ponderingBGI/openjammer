/**
 * Export on the core: the dialog's settings as the engine's `render song`
 * request, its answer as the dialog's report, and the file delivered: in a
 * browser its bytes are fetched and downloaded; the desktop app copies it from
 * the path the engine gives (`saveRenderOnDesktop`). The agent's `export_song`
 * goes through {@link exportForAgentOnCore} and leaves the file where the engine
 * keeps it.
 */

import type { CoreSession } from '../../core/CoreSession';
import { fetchRender, renderSong, type RenderAsk, type Rendered, type RenderFollow, type RenderOutcome } from '../../core/coreRender';
import { extensionFor } from './exportSpec';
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

/** Download a render in a browser. Resolves to null once it is downloaded, or why not. */
export async function downloadRender(session: CoreSession, rendered: Rendered, fileName: string): Promise<string | null> {
    const bytes = await fetchRender(session, rendered);
    if (typeof bytes === 'string') return bytes;
    const type = rendered.format === 'flac' ? 'audio/flac' : 'audio/wav';
    const url = URL.createObjectURL(new Blob([bytes.slice().buffer], { type }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
    return null;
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
 * The agent's `export_song` on the core: the same request as the dialog, the
 * file left in the patch's folder of stored bytes (the engine writes nowhere
 * else). Resolves to the report with the engine's path and notes, or throws why not.
 */
export async function exportForAgentOnCore(
    session: CoreSession,
    spec: BounceSpec,
    name: string,
    follow?: RenderFollow,
): Promise<ExportStats & { constant: string; notes: string[] }> {
    const outcome = await renderSong(session, renderAskOf(spec, name), follow);
    if (outcome.status !== 'rendered') throw new Error(whyNot(outcome));
    return { ...statsOf(outcome.rendered, outcome.rendered.path), constant: outcome.rendered.constant, notes: outcome.notes };
}
