/**
 * Stored bytes a served patch names and lacks (`missing blob:<hash>`), found
 * again in files the person points at: the core's side of the relink sheet.
 *
 * - **The same bytes** (the file as it is, or the WAV or PNG the page would
 *   write of it) are handed to the engine as they are. The patch does not change, so
 *   there is nothing to undo, and every input that names them plays again.
 * - **Other bytes** (the person picked another take of the kick) replace what
 *   each input that read the missing ones names, one undo step per input, as
 *   a load on the node would.
 *
 * A folder is searched by name: a file whose name, as a blob may hold it, is
 * the missing one's, or has its stem with the ending of another sound, or photo.
 */

import type { CoreGraphBinding } from './coreGraph';
import { blobName, parseBlobRef, sha256Hex, type MissingBlob, BLOB_MAX } from './coreLive';
import { refreshMissing } from './coreLiveStore';
import { asWav, loadBlob, SOUND_FILE, WAV_KINDS } from './coreSamples';
import { asStill } from './coreStills';
import { isPhotoFile, PHOTO_KIND } from './pictureRefs';

/** What became of one missing blob. */
type RelinkResult =
    | { hash: string; how: 'supplied' | 'replaced'; file: string }
    | { hash: string; how: 'refused'; file: string; why: string };

const sound = (name: string) => SOUND_FILE.test(name);
const photo = (name: string) => isPhotoFile({ name, type: '' });

const stem = (name: string) => name.replace(/\.[^.]*$/, '').toLowerCase();

/**
 * Whether a file is a likely stand-in for a missing blob, by its name: the
 * same name, or (sounds and photos, since only those are converted) the same
 * stem with another ending. `kick.txt` is never `kick.wav`.
 */
export function namesMatch(missing: MissingBlob, fileName: string): boolean {
    if (!missing.name) return false;
    const name = blobName(fileName);
    if (name === missing.name) return true;
    const converted = [sound, photo].some((is) => is(name) && is(missing.name));
    return converted && stem(name) === stem(missing.name) && stem(name) !== '';
}

/** The files of a list a missing blob may be found in: the same name first, then the same stem. */
export function filesFor(missing: MissingBlob, files: readonly File[]): File[] {
    const named = files.filter((file) => namesMatch(missing, file.name));
    const exact = (file: File) => blobName(file.name) === missing.name;
    return [...named.filter(exact), ...named.filter((file) => !exact(file))];
}

/** The bytes of a file that are the ones a hash names, as they are or as the page writes them for what reads them; else null. */
async function sameBytes(file: File, hash: string, as: 'wav' | 'picture' | 'raw'): Promise<Uint8Array | null> {
    if (file.size > BLOB_MAX) return null;
    const raw = new Uint8Array(await file.arrayBuffer());
    if ((await sha256Hex(raw)) === hash) return raw;
    if (as === 'raw') return null;
    const made = as === 'wav' ? await asWav(raw, file.name) : await asStill(raw, file.name);
    if (typeof made !== 'string' && (await sha256Hex(made.bytes)) === hash) return made.bytes;
    return null;
}

/** Supply a missing blob from the file that holds its bytes; if none does, the first file replaces it where it was read. */
export async function relinkBlob(binding: CoreGraphBinding, missing: MissingBlob, files: readonly [File, ...File[]]): Promise<RelinkResult> {
    // A WAV the kinds read, by what reads it (a sampler, a sample, a convolution's
    // impulse), not only by the name; a picture for a photo
    // node; a SoundFont or a plugin's state stays raw.
    const kindOf = (reader: string) => binding.session.patch.nodes.get(reader.slice(0, reader.lastIndexOf('.')))?.kind ?? '';
    const wav = /\.wav$/i.test(missing.name) || missing.readers.some((reader) => WAV_KINDS.has(kindOf(reader)));
    const as = wav ? 'wav' : missing.readers.some((reader) => kindOf(reader) === PHOTO_KIND) ? 'picture' : 'raw';
    for (const file of files) {
        // One that cannot be read holds nothing: the next may.
        const same = await sameBytes(file, missing.hash, as).catch(() => null);
        if (!same) continue;
        const answer = await binding.session.sendBlob(missing.hash, same);
        await refreshMissing(binding.session);
        return answer.ok
            ? { hash: missing.hash, how: 'supplied', file: file.name }
            : { hash: missing.hash, how: 'refused', file: file.name, why: answer.reasons.join('; ') || 'the engine did not take the bytes' };
    }
    const file = files[0];
    if (missing.readers.length === 0) return { hash: missing.hash, how: 'refused', file: file.name, why: missing.inSong ? 'it is another recording than the one the song plays' : 'no input reads it, and the file holds other bytes' };
    let replaced = 0;
    for (const reader of missing.readers) {
        const dot = reader.lastIndexOf('.');
        // Read again before each: an input may have been given another file meanwhile, which stays.
        const now = parseBlobRef(binding.session.patch.nodes.get(reader.slice(0, dot))?.sets.get(reader.slice(dot + 1)) ?? '');
        if (now?.hash !== missing.hash) continue;
        replaced++;
        let why: string | null = null;
        await loadBlob(binding, reader.slice(0, dot), reader.slice(dot + 1), file, (load) => {
            if (load.stage === 'refused') why = load.reason;
        }, as);
        if (why) return { hash: missing.hash, how: 'refused', file: file.name, why };
    }
    if (replaced === 0) return { hash: missing.hash, how: 'refused', file: file.name, why: 'no input reads it any more' };
    return { hash: missing.hash, how: 'replaced', file: file.name };
}
