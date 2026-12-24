/** An old project brought into the open one, as one step of undo: from a file, or what the old desktop app left. The report says what came and what could not. */

import { toast } from 'sonner';
import { useImportReport } from '../components/Dialogs/importReportStore';
import { useCanvasStore } from '../store/canvasStore';
import { useGraphStore } from '../store/graphStore';
import type { CoreGraphBinding } from './coreGraph';
import { useCoreRuntime } from './coreRuntime';

async function bring(name: string, into: (binding: CoreGraphBinding) => Promise<void>): Promise<void> {
    const { binding } = useCoreRuntime.getState();
    if (!binding || binding.session.status !== 'live') {
        toast.error('The engine is not connected yet. Import again once it plays.');
        return;
    }
    try {
        await into(binding);
    } catch (error) {
        console.error(`Failed to import ${name}:`, error);
        toast.error(`${name} could not be imported`, { description: (error as Error).message });
    }
}

const bringFile = (file: File): Promise<void> => bring(file.name, async (binding) => {
    const [{ importIntoCore }, text] = await Promise.all([import('./coreImport'), file.text()]);
    const report = await importIntoCore(binding, text);
    await binding.idle();
    // Bring what came into view, with what was there.
    const bounds = useGraphStore.getState().getNodesBounds();
    if (bounds) useCanvasStore.getState().fitToNodes(bounds, window.innerWidth, window.innerHeight);
    useImportReport.getState().show(report);
});

/** Choose the file of an old project. */
export function pickOldProject(): void {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,.openjammer';
    input.addEventListener('change', () => { if (input.files?.[0]) void bringFile(input.files[0]); });
    input.click();
}

/** The last canvas of the old desktop app. */
export const bringDesktopSong = (): Promise<void> => bring('The old song', async (binding) => {
    const { desktopOldSongParts, importOldSongOnDesktop } = await import('./desktopOldSong');
    await importOldSongOnDesktop(binding, await desktopOldSongParts());
});
