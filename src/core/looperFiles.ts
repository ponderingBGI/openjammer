/**
 * A sound let go on a looper: a file, or a sound of the library, becomes a
 * layer of the loop. On an empty looper it is the loop, and plays at once.
 */

import { keptInfo } from './audition';
import type { CoreGraphBinding } from './coreGraph';
import { addToLibrary, constantOf, itemIdOf } from './coreLibrary';
import { parseBlobRef } from './coreLive';
import type { SoundLetGo } from './coreSamples';
import { onceKept } from './keptDrag';
import { looperLayer } from './kindPorts';
import { freeLayer, layerFiles, playWhenLoaded } from './looperTakes';
import { asSample } from './playerSongs';
import { useLibraryStore } from '../store/libraryStore';

/** The most samples a loop holds: half of the room a looper has (`POOL` in `audio.looper`). */
const MOST_SAMPLES = 1 << 23;

/** Lay a sound in a looper, one step of undo. Resolves to why not, or null. */
export async function loadLayer(binding: CoreGraphBinding, node: string, sound: SoundLetGo): Promise<string | null> {
    const { hub, session } = binding;
    let constant: string;
    if ('file' in sound) {
        // As a looper reads it, however long: a song would be kept as its file was made.
        const [added] = await addToLibrary(session, [await sound.file()], 'pad');
        if (!added || 'why' in added) return `${sound.name}: ${added?.why ?? 'could not be read'}`;
        const item = useLibraryStore.getState().items[itemIdOf(added.hash)];
        if (!item) return `${sound.name} could not be kept`;
        constant = constantOf({ item, blob: { hash: added.hash, size: item.fileSize, where: 'here', name: item.relativePath, readers: [] } });
    } else constant = await asSample(session, await onceKept(sound.constant));
    const ref = parseBlobRef(constant);
    if (!ref) return 'that is no sound';
    const files = layerFiles(hub, node);
    // One of its own rows, let go where it was picked up.
    if (files.some((file) => parseBlobRef(file)?.hash === ref.hash)) return null;
    // The first is the loop, all of it; one laid over it is cut where the loop ends.
    if (!files.length && !Number(hub.get(`${node}.kept`))) {
        const [info, audio] = await Promise.all([keptInfo(session, ref.hash), session.audio()]);
        if (!info) return `${ref.name || 'it'} is no sound a looper plays`;
        const most = MOST_SAMPLES / 2 / (audio?.rate || 48_000);
        if (info.shape.seconds > most) return `A loop is ${Math.floor(most)} seconds at most. Let a song go on the canvas.`;
    }
    const layer = freeLayer(hub, node);
    if (layer === null) return 'No room for another layer';
    playWhenLoaded(hub, node);
    const taken = await binding.setInput(node, looperLayer(layer), constant, 'Load a loop');
    return taken ? null : 'the engine did not take it';
}
