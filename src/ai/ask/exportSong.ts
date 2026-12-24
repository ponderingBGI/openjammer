/** `export_song`: the song rendered by the engine, the same request as the Export dialog's. */

import { exportForAgentOnCore } from '../../components/Export/coreSongExport';
import { safeExportFilename } from '../../components/Export/exportSpec';
import type { BounceSpec } from '../../components/Export/types';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { inWebCore } from '../../core/coreSwitch';
import { useArrangementStore } from '../../store/arrangementStore';
import type { Found } from './runTool';

const RATES = new Set([44_100, 48_000, 88_200, 96_000]);

export async function exportSong(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<Found> {
    const sampleRate = Number(args.sampleRate ?? 48_000);
    const bitDepth = String(args.bitDepth ?? '24');
    const format = String(args.format ?? 'wav');
    const tail = (args.tail ?? { mode: 'auto' }) as { mode?: string; seconds?: unknown };
    if (!RATES.has(sampleRate)) return { ok: false, summary: `export_song: sampleRate is 44100, 48000, 88200 or 96000, not ${String(args.sampleRate)}.` };
    if (!['16', '24', '32f'].includes(bitDepth)) return { ok: false, summary: `export_song: bitDepth is 16, 24 or 32f, not ${bitDepth}.` };
    if (format !== 'wav' && format !== 'flac') return { ok: false, summary: `export_song: format is wav or flac, not ${format}.` };
    if (format === 'flac' && bitDepth === '32f') return { ok: false, summary: 'export_song: FLAC holds 16 or 24 bits, not 32-bit floats.' };
    const seconds = Number(tail.seconds);
    if (tail.mode === 'fixed' && !(Number.isFinite(seconds) && seconds >= 0)) return { ok: false, summary: 'export_song: a fixed tail needs seconds of 0 or more.' };
    const spec: BounceSpec = {
        sampleRate: sampleRate as BounceSpec['sampleRate'],
        bitDepth: bitDepth as BounceSpec['bitDepth'],
        format,
        tail: tail.mode === 'fixed' ? { mode: 'fixed', seconds } : { mode: 'auto' },
    };
    const name = safeExportFilename(useArrangementStore.getState().arrangement?.name);
    const inPage = inWebCore();
    try {
        const data = await exportForAgentOnCore({ session: binding.session, idle: binding.idle ? () => binding.idle() : undefined }, spec, name, {}, inPage);
        const notes = data.notes.length ? ` The engine said: ${data.notes.join(' ')}` : '';
        const peak = Number.isFinite(data.maxSamplePeakDbfs) ? `${data.maxSamplePeakDbfs.toFixed(2)} dBFS` : 'silence';
        return {
            ok: true,
            summary: `Exported the song: ${(data.frames / data.sampleRate).toFixed(2)} s, ${data.lufs === null ? '' : `${data.lufs.toFixed(1)} LUFS, `}peak ${peak}, ${data.clippedSampleCount} clipped sample(s), ${inPage ? `downloaded as ${data.path}, where their browser puts downloads` : `at ${data.path}`}.${notes}`,
            data,
        };
    } catch (error) {
        return { ok: false, summary: `export_song: ${error instanceof Error ? error.message : String(error)}` };
    }
}
