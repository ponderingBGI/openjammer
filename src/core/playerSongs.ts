/**
 * The song of an `audio.player`: its file is kept as it is, in the quality it
 * was made in, where the core reads it (`core/oj-sound`), and as a WAV of what
 * the browser hears in it where it does not (Opus).
 */

import type { CoreGraphBinding } from './coreGraph';
import { loadBlob, type SampleLoad } from './coreSamples';
import { playerReads } from './soundFiles';

/** What was set by hand for the song before, which another song has no use for. */
const OF_THE_SONG = { bpm: '0', first: '-1', cue: '-1', loop: '0' } as const;

function letGo(binding: CoreGraphBinding, node: string): Record<string, string> {
    const sets = binding.session.patch.nodes.get(node)?.sets;
    return Object.fromEntries(Object.entries(OF_THE_SONG).filter(([port, none]) => sets?.has(port) && Number(sets.get(port)) !== Number(none)));
}

/** Give a player another song, from its file. */
export async function loadSong(binding: CoreGraphBinding, node: string, file: File, report: (load: SampleLoad) => void): Promise<void> {
    const head = new Uint8Array(await file.slice(0, 256).arrayBuffer().catch(() => new ArrayBuffer(0)));
    await loadBlob(binding, node, 'song', file, report, playerReads(head) ? 'raw' : 'wav', undefined, letGo(binding, node));
}

/** Give a player another song that is kept beside the patch. */
export const setSong = (binding: CoreGraphBinding, node: string, constant: string): Promise<boolean> => binding.setInput(node, 'song', constant, 'Load song', letGo(binding, node));

/** The same as lines of an edit: `sets` is what the player has set. */
export const songLines = (id: string, sets: ReadonlyMap<string, string>, constant: string): string[] => [
    `set ${id}.song ${constant}`,
    ...Object.entries(OF_THE_SONG).flatMap(([port, none]) => (sets.has(port) ? [`set ${id}.${port} ${none}`] : [])),
];
