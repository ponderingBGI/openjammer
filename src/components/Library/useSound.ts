/** What is done with a sound of the shelf, wherever it is shown: heard, put on the canvas, taken in the hand. */

import { toast } from 'sonner';
import { listensTo } from '../../artists/countPlays';
import { hear, hearFile, isShort, keptBytes } from '../../core/audition';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { constantOf, endingOf, fileOf } from '../../core/coreLibrary';
import { coreParts } from '../../core/coreParts';
import type { CoreSession } from '../../core/CoreSession';
import { placeSound } from '../../core/dropFiles';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import type { Position } from '../../engine/types';
import type { Picked } from '../../folders/folderSource';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { fileOfSound, idOfFolder, lookThrough, putFolder, useFolderStore } from '../../store/folderStore';
import { recordLibraryEdit } from '../../store/libraryVerbs';
import { placeInSight } from '../../utils/canvasInSight';
import { holdSounds } from '../../utils/droppedFiles';
import { heardAs, type ShelfRow } from './shelf';

export const wordsOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The file of a sound the person has, wherever it lies. Rejects with why there is none. */
export async function fileOfRow(session: CoreSession, { name, kept, file }: ShelfRow): Promise<File> {
    if (!kept) return fileOfSound(file!.folder, file!.sound.path);
    const bytes = await keptBytes(session, kept.blob.hash);
    if (!bytes) throw new Error('Cannot be read');
    return new File([bytes.slice()], `${name}${endingOf(kept.blob)}`);
}

/** Play a sound the person has. False when it cannot be played. */
export function hearRow(session: CoreSession, row: ShelfRow, part?: number, read = () => fileOfRow(session, row)): Promise<boolean> {
    const { id, name, artist, kept, file, seconds } = row;
    const short = kept ? isShort({ seconds, size: kept.blob.size }) : isShort(file!.sound);
    listensTo(heardAs(row), artist ? { who: { artist, title: name } } : kept && !short ? { file: fileOf(kept.blob) } : null);
    return kept ? hear(session, kept.blob.hash, part, short) : hearFile(id, short, read, part);
}

/** Put it on the canvas, at a place or where there is room in sight. */
export async function placeRow(binding: CoreGraphBinding, row: ShelfRow, at?: Position): Promise<void> {
    const level = useCanvasNavigationStore.getState().currentViewNodeId;
    const place = at ?? placeInSight({ width: 260, height: 200 }, level);
    if (row.kept) return void (await placeSound(binding, constantOf(row.kept), place, level));
    try {
        await coreParts()?.dropFiles([await fileOfRow(binding.session, row)], place, level);
    } catch (error) {
        toast.error(`${row.name} could not be read`, { description: wordsOf(error) });
    }
}

/** Take some in the hand, for the canvas, a pad, or a track. */
export function holdRows(rows: readonly ShelfRow[], transfer: DataTransfer, file: (row: ShelfRow) => Promise<File>): void {
    transfer.effectAllowed = 'copy';
    transfer.setData('text/plain', rows.map(({ name }) => name).join('\n'));
    if (rows.length === 1 && rows[0]!.kept) transfer.setData(BLOB_DRAG_TYPE, constantOf(rows[0]!.kept));
    else holdSounds(transfer, rows.map((one) => ({ name: one.name, file: () => file(one) })));
}

/** Have a folder of the person's on the shelf. Resolves once its sounds are listed. */
export async function addFolder(picking: Promise<Picked | null>): Promise<boolean> {
    try {
        const picked = await picking;
        if (!picked) return false;
        const id = await idOfFolder(picked);
        recordLibraryEdit('Add folder', () => putFolder(id, picked));
        await lookThrough(id);
        if (!useFolderStore.getState().folders[id]?.sounds.length) toast.warning(`No sounds in ${picked.name}`);
        return true;
    } catch (error) {
        toast.error('The folder could not be read', { description: wordsOf(error) });
        return false;
    }
}
