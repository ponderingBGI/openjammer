/** From one sound to the next: an instrument plays another in its place, a plugin its next one, asked for by name or with a pad. */

import { useGraphStore } from '../store/graphStore';
import { otherSound } from './coreInstruments';
import { useCoreRuntime } from './coreRuntime';
import { playInstrument } from './names';
import { CORE_KIND_KEY } from './nodeKeys';
import { playSound, soundAfter } from './pluginSounds';
import { OLDER_KINDS, recordedOf } from './recorded';
import { tryOut } from './tryOut';

export interface NextSound {
    name: string;
    play: () => Promise<void>;
    /** Lets it be heard. A plugin's loads for a moment first: the next key does. */
    tryOut?: () => void;
}

/** What `id` would play next, if it is one of the instruments that are turned through. */
export function nextSound(id: string | undefined, by: 1 | -1, alike = false): NextSound | undefined {
    const node = id === undefined ? undefined : useGraphStore.getState().nodes.get(id);
    const { [CORE_KIND_KEY]: kind, family = 0 } = (node?.data ?? {}) as { [CORE_KIND_KEY]?: string; family?: number };
    if (!node || !kind) return undefined;
    if (recordedOf(kind) || OLDER_KINDS.has(kind)) {
        const choice = otherSound(kind, family, by, alike);
        return { name: choice.name, play: () => playInstrument(node.id, choice), tryOut: () => tryOut(node.id, choice) };
    }
    const { binding } = useCoreRuntime.getState();
    const sound = binding && soundAfter(node.id, kind, node.name, by, alike);
    return sound ? { name: sound.name, play: () => playSound(binding, sound, { targetKinds: [], selectedIds: [node.id], node }) } : undefined;
}

/** Play it. `quietly`: without a note to hear it by, which a room would hear too. */
export async function goToSound(next: NextSound | undefined, quietly = false): Promise<void> {
    if (!next) return;
    await next.play();
    if (!quietly) next.tryOut?.();
}
