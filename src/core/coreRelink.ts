/**
 * Stored bytes a served patch names and lacks (`missing blob:<hash>`), found
 * again in files the person points at: the core's side of the relink sheet.
 *
 * - **The same bytes** (the file as it is, or the WAV the page would write of
 *   it) are handed to the engine as they are. The patch does not change, so
 *   there is nothing to undo, and every input that names them plays again.
 * - **Other bytes** (the person picked another take of the kick) replace what
 *   each input that read the missing ones names, one undo step per input, as
 *   a load on the node would.
 *
 * A folder is searched by name: a file whose name, as a blob may hold it, is
 * the missing one's, or has its stem with another sound file's ending.
 */

import type { CoreGraphBinding } from './coreGraph';
import { blobName, sha256Hex, type MissingBlob, BLOB_MAX } from './coreLive';
import { refreshMissing } from './coreLiveStore';
import { asWav, loadBlob } from './coreSamples';

/** What became of one missing blob. */
export type RelinkResult =
    | { hash: string; how: 'supplied' | 'replaced'; file: string }
    | { hash: string; how: 'refused'; file: string; why: string };

const stem = (name: string) => name.replace(/\.[^.]*$/, '').toLowerCase();

/** Whether a file is a likely stand-in for a missing blob, by its name. */
export function namesMatch(missing: MissingBlob, fileName: string): boolean {
    if (!missing.name) return false;
    const name = blobName(fileName);
    return name === missing.name || (stem(name) === stem(missing.name) && stem(name) !== '');
}

/** The file of a list a missing blob is best found in: the same name first, then the same stem. */
export function fileFor(missing: MissingBlob, files: readonly File[]): File | null {
    const named = files.filter((file) => namesMatch(missing, file.name));
    return named.find((file) => blobName(file.name) === missing.name) ?? named[0] ?? null;
}

/** The bytes of a file that are the ones a hash names, as they are or as the WAV the page writes; else null. */
async function sameBytes(file: File, hash: string, wav: boolean): Promise<Uint8Array | null> {
    if (file.size > BLOB_MAX) return null;
    const raw = new Uint8Array(await file.arrayBuffer());
    if ((await sha256Hex(raw)) === hash) return raw;
    if (!wav) return null;
    const made = await asWav(raw, file.name);
    if (typeof made !== 'string' && (await sha256Hex(made.bytes)) === hash) return made.bytes;
    return null;
}

/** Supply a missing blob from a file: its own bytes if they are the same, else the file replaces it where it was read. */
export async function relinkBlob(binding: CoreGraphBinding, missing: MissingBlob, file: File): Promise<RelinkResult> {
    const wav = /\.wav$/i.test(missing.name) || missing.readers.some((reader) => /\.(sample|zone\d*)$/.test(reader));
    const same = await sameBytes(file, missing.hash, wav);
    if (same) {
        const answer = await binding.session.sendBlob(missing.hash, same);
        await refreshMissing(binding.session);
        return answer.ok
            ? { hash: missing.hash, how: 'supplied', file: file.name }
            : { hash: missing.hash, how: 'refused', file: file.name, why: answer.reasons.join('; ') || 'the engine did not take the bytes' };
    }
    if (missing.readers.length === 0) return { hash: missing.hash, how: 'refused', file: file.name, why: 'no input reads it, and the file holds other bytes' };
    for (const reader of missing.readers) {
        const dot = reader.lastIndexOf('.');
        let why: string | null = null;
        await loadBlob(binding, reader.slice(0, dot), reader.slice(dot + 1), file, (load) => {
            if (load.stage === 'refused') why = load.reason;
        }, wav ? 'wav' : 'raw');
        if (why) return { hash: missing.hash, how: 'refused', file: file.name, why };
    }
    return { hash: missing.hash, how: 'replaced', file: file.name };
}
