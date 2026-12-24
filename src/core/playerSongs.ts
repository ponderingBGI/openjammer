/**
 * The song of an `audio.player`: its file is kept as it is, in the quality it
 * was made in, where the core reads it (`core/oj-sound`), and as a WAV of what
 * the browser hears in it where it does not (Opus).
 */

import type { CoreGraphBinding } from './coreGraph';
import { BLOB_MAX, blobName, sha256Hex } from './coreLive';
import { refreshMissing } from './coreLiveStore';
import { asWav, type SampleLoad } from './coreSamples';
import { playerReads } from './soundFiles';

/** What was set by hand for the song before, which another song has no use for. */
const OF_THE_SONG = { bpm: '0', first: '-1', cue: '-1', loop: '0' } as const;

function letGo(binding: CoreGraphBinding, node: string): Record<string, string> {
    const sets = binding.session.patch.nodes.get(node)?.sets;
    return Object.fromEntries(Object.entries(OF_THE_SONG).filter(([port, none]) => sets?.has(port) && Number(sets.get(port)) !== Number(none)));
}

/** Give a player another song, from its file. The project keeps it first, so that it is there when the player asks for it. */
export async function loadSong(binding: CoreGraphBinding, node: string, file: File, report: (load: SampleLoad) => void): Promise<void> {
    const refuse = (reason: string) => report({ stage: 'refused', name: file.name, reason });
    if (file.size > BLOB_MAX) return refuse(`${file.name} is larger than 256 MiB`);
    const raw = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
    if (!raw) return refuse(`${file.name} could not be read`);
    const made = playerReads(raw) ? { bytes: raw, name: blobName(file.name) } : await asWav(raw, file.name);
    if (typeof made === 'string') return refuse(made);
    const hash = await sha256Hex(made.bytes);
    const kept = await binding.session.keepBlob(hash, made.bytes);
    if (!kept.ok) return refuse(kept.reasons[0] ?? 'the engine did not keep it');
    if (!(await setSong(binding, node, `blob:${hash}:${made.name}`))) return refuse(`the engine did not take ${file.name}`);
    await refreshMissing(binding.session);
    report({ stage: 'done', name: made.name, hash });
}

/** Give a player another song that is kept beside the patch. */
export const setSong = (binding: CoreGraphBinding, node: string, constant: string): Promise<boolean> => binding.setInput(node, 'song', constant, 'Load song', letGo(binding, node));

/** The same as lines of an edit: `sets` is what the player has set. */
export const songLines = (id: string, sets: ReadonlyMap<string, string>, constant: string): string[] => [
    `set ${id}.song ${constant}`,
    ...Object.entries(OF_THE_SONG).flatMap(([port, none]) => (sets.has(port) ? [`set ${id}.${port} ${none}`] : [])),
];
