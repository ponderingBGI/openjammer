/**
 * Export in one press: the whole song as a 24-bit WAV at 48 kHz, under the
 * project's name, with its ring-out. It is written while the person plays on;
 * a line in the corner says how far it is, and where the file went. Another
 * format is one press from there (`ExportDialog`).
 */

import { toast } from 'sonner';
import { cancelRender, saveRenderOnDesktop } from '../../core/coreRender';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { tauriBridge } from '../../core/desktopBridge';
import { downloadFile } from '../../core/web/webRender';
import type { Arrangement } from '../../song/types';
import { downloadRender, renderAskOf, renderCurrentSong, renderSongInPage, whyNot, type ExportLine } from './coreSongExport';
import { clipWarning, extensionFor, safeExportFilename } from './exportSpec';
import { exportName } from './projectName';
import type { BounceSpec } from './types';

/** What a song is exported as when nobody says otherwise. */
export const USUAL: BounceSpec = { sampleRate: 48_000, format: 'wav', bitDepth: '24', tail: { mode: 'auto' } };

const LINE = 'export';
let running = false;

export async function exportNow(arrangement: Arrangement, another: () => void): Promise<void> {
    if (running) return;
    running = true;
    const name = safeExportFilename(exportName(arrangement.name));
    const file = `${name}.${extensionFor(USUAL)}`;
    try {
        const made = await write(name, file);
        if (made === null) {
            toast.dismiss(LINE);
            return;
        }
        toast.success(file, {
            id: LINE,
            description: clipWarning(made.clipped) ? 'Too loud in places. Lower the speaker and export again.' : made.at,
            action: { label: 'Other format', onClick: another },
        });
    } catch (error) {
        toast.error('Not exported', { id: LINE, description: error instanceof Error ? error.message : String(error), action: { label: 'Other format', onClick: another } });
    } finally {
        running = false;
    }
}

/** Write the song and hand over its file: how much of it clipped, and where it is when the person chose; null when they stopped it. Throws why not. */
async function write(name: string, file: string): Promise<{ clipped: number; at?: string } | null> {
    const binding = useCoreRuntime.getState().binding;
    const idle = binding?.idle ? () => binding.idle() : undefined;
    let stop: () => void = () => undefined;
    const say = (percent: number) => toast.loading(file, { id: LINE, description: `${percent}%`, action: { label: 'Stop', onClick: () => stop() } });
    const onProgress = (fraction: number) => say(Math.round(fraction * 100));
    say(0);
    if (inWebCore()) {
        const outcome = await renderSongInPage({ idle }, renderAskOf(USUAL, name), file, { onProgress }, (cancel) => { stop = cancel; });
        if (outcome.status === 'cancelled') return null;
        if (outcome.status !== 'rendered') throw new Error(whyNot(outcome));
        downloadFile(outcome.file, file);
        return { clipped: outcome.rendered.clipped };
    }
    if (!binding?.session) throw new Error('The page is not connected to the engine.');
    const line: ExportLine = { session: binding.session, idle };
    stop = () => void cancelRender(line.session);
    const outcome = await renderCurrentSong(line, renderAskOf(USUAL, name), { onProgress });
    if (outcome.status === 'cancelled') return null;
    if (outcome.status !== 'rendered') throw new Error(whyNot(outcome));
    const { rendered } = outcome;
    if (inDesktopCore()) {
        const bridge = tauriBridge();
        if (!bridge) throw new Error(`The desktop app did not answer. The file is kept beside the patch at ${rendered.path}`);
        const to = await saveRenderOnDesktop(bridge.invoke, rendered, file);
        return to === null ? null : { clipped: rendered.clipped, at: to };
    }
    const why = await downloadRender(line.session, rendered, file);
    if (why) throw new Error(why);
    return { clipped: rendered.clipped };
}
