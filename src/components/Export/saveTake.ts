/** A take as a file of the person's own: a recorded set to send to somebody. */

import { toast } from 'sonner';
import { keptBytes } from '../../core/audition';
import { saveRenderOnDesktop } from '../../core/coreRender';
import { parseBlobRef } from '../../core/coreLive';
import type { CoreSession } from '../../core/CoreSession';
import type { CoreTake } from '../../core/coreLiveStore';
import { inDesktopCore } from '../../core/coreSwitch';
import { tauriBridge } from '../../core/desktopBridge';
import { downloadFile } from '../../core/web/webRender';
import { useArrangementStore } from '../../store/arrangementStore';
import { safeExportFilename } from './exportSpec';
import { exportName } from './projectName';

/** Save the take a recorder calls its `number`th. The app copies the file, however long the take is; a page downloads it. */
export async function saveTake(session: CoreSession, take: CoreTake, number: number): Promise<void> {
    const hash = parseBlobRef(take.constant)?.hash;
    if (!hash) return;
    const file = `${safeExportFilename(exportName(useArrangementStore.getState().arrangement?.name ?? ''))} take ${number}.wav`;
    try {
        const bridge = inDesktopCore() ? tauriBridge() : null;
        if (bridge) {
            const to = await saveRenderOnDesktop(bridge.invoke, { path: hash }, file);
            if (to !== null) toast.success(file, { description: to });
            return;
        }
        const bytes = await keptBytes(session, hash);
        if (!bytes) throw new Error('The engine did not give the take. It is in the library.');
        downloadFile(new Blob([bytes as BlobPart], { type: 'audio/wav' }), file);
    } catch (error) {
        toast.error('Not saved', { description: error instanceof Error ? error.message : String(error) });
    }
}
