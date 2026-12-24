/**
 * The song of an `audio.player`: its file is kept as it is, in the quality it
 * was made in, where the core reads it (`core/oj-sound`), and as a WAV of what
 * the browser hears in it where it does not (WebM).
 */

import { rememberSong } from '../artists/plays';
import { keptBytes } from './audition';
import type { CoreGraphBinding } from './coreGraph';
import { BLOB_MAX, blobName, parseBlobRef, sha256Hex } from './coreLive';
import { refreshMissing } from './coreLiveStore';
import { asWav, readWav, type SampleLoad } from './coreSamples';
import type { CoreSession } from './CoreSession';
import { isSong } from './dropSounds';
import { playerReads, soundLength } from './soundFiles';

/** What was set by hand for the song before, which another song has no use for. */
const OF_THE_SONG = { bpm: '0', first: '-1', cue: '-1', loop: '0' } as const;

function letGo(binding: CoreGraphBinding, node: string): Record<string, string> {
    const sets = binding.session.patch.nodes.get(node)?.sets;
    return Object.fromEntries(Object.entries(OF_THE_SONG).filter(([port, none]) => sets?.has(port) && Number(sets.get(port)) !== Number(none)));
}

/** A sound that is long enough for a song, with its file as it was made where the core reads it. Null when it is a sample, a string says why it cannot be read. */
export async function songOf(raw: Uint8Array, fileName: string): Promise<{ bytes: Uint8Array; name: string; seconds: number } | string | null> {
    const said = await soundLength(raw);
    if (said !== null && !isSong(said)) return null;
    const plays = playerReads(raw);
    if (plays && said !== null) return { bytes: raw, name: blobName(fileName), seconds: said };
    // What the core does not read, and what nobody can tell the length of, is decoded here.
    const wav = await asWav(raw, fileName);
    if (typeof wav === 'string') return plays ? null : wav;
    const seconds = said ?? wav.wav.frames / wav.wav.rate;
    if (!isSong(seconds)) return null;
    return { ...(plays ? { bytes: raw, name: blobName(fileName) } : wav), seconds };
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
    rememberSong(hash, raw, file.name);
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

/** The bytes of a sound the project keeps as the kinds that play samples read them: its own, or for a song kept as its file was made a WAV of it, kept beside it. Rejects with why. */
export async function asSample(session: CoreSession, constant: string): Promise<string> {
    const ref = parseBlobRef(constant);
    const bytes = ref && await keptBytes(session, ref.hash);
    if (!ref || !bytes?.length || typeof readWav(bytes) !== 'string') return constant;
    const made = await asWav(bytes, ref.name);
    if (typeof made === 'string') throw new Error(made);
    const hash = await sha256Hex(made.bytes);
    const kept = await session.keepBlob(hash, made.bytes);
    if (!kept.ok) throw new Error(kept.reasons[0] ?? 'the engine did not keep it');
    return `blob:${hash}:${made.name}`;
}
