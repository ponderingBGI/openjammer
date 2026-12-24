/**
 * The song and a file of each of its tracks, for a mix somewhere else. A
 * track's file is what it adds to the song: through its effects, its level and
 * the groups it is in, without the master (`only=` in `core/docs/service.md`).
 * All files begin at bar 1 and are as long as the song's, so that they line up
 * wherever they are put, and laid one on the other they are the song before
 * its master. A track that is not heard in the song, a group (its tracks have
 * files) and a finished song to compare with have none.
 */

import type { RenderAsk, Rendered, RenderFollow, RenderOutcome } from '../../core/coreRender';
import { hearsOthers } from '../../song/groups';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { silentIn } from '../../song/unroll';
import { safeExportFilename } from './exportSpec';

type NotMade = Exclude<RenderOutcome, { status: 'rendered' }>;
/** A render that was made: its report, and in a page the file itself. */
export interface Made {
    status: 'rendered';
    rendered: Rendered;
    notes: string[];
    file?: Blob;
}

export interface ExportedFile {
    fileName: string;
    made: Made;
    /** The track it is the sound of; none for the song. */
    trackId?: string;
}

/** The file of one track. */
interface TrackFile extends ExportedFile {
    trackId: string;
    name: string;
    colour?: string;
}

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/** The tracks of a song that get a file of their own, in the order of the lanes. */
export function tracksToExport({ tracks }: Pick<Arrangement, 'tracks'>): ArrangementTrack[] {
    const silent = silentIn({ tracks });
    return tracks.filter((track) => !track.aside && !hearsOthers(tracks, idOf(track)) && !silent.has(idOf(track)) && track.clips.some((clip) => !clip.mute));
}

/** How long a file rings on past the song's end, to the frame. */
const tailOf = ({ frames, main, rate }: Rendered): number => (frames - Math.round(main * rate)) / rate;

/**
 * Render the song, then each of its tracks as long as the song came out.
 * `render` makes one file; the first that is not made ends it, with its why.
 */
export async function renderTracks(
    arrangement: Arrangement,
    ask: RenderAsk,
    songFile: string,
    render: (ask: RenderAsk, fileName: string, follow: RenderFollow) => Promise<Made | NotMade>,
    follow: Pick<RenderFollow, 'onProgress'> = {},
): Promise<{ status: 'rendered'; song: ExportedFile; tracks: TrackFile[]; notes: string[] } | NotMade> {
    const tracks = tracksToExport(arrangement);
    const files = tracks.length + 1;
    const nth = (n: number): RenderFollow => ({ onProgress: (fraction, seconds) => follow.onProgress?.((n + fraction) / files, seconds) });
    const song = await render(ask, songFile, nth(0));
    if (song.status !== 'rendered') return song;
    const tail = tailOf(song.rendered);
    const ending = songFile.slice(songFile.lastIndexOf('.'));
    const digits = Math.max(2, String(tracks.length).length);
    const done: TrackFile[] = [];
    for (const [index, track] of tracks.entries()) {
        const name = track.name ?? track.ref;
        const fileName = `${String(index + 1).padStart(digits, '0')} ${safeExportFilename(name)}${ending}`;
        const outcome = await render({ ...ask, tail, only: idOf(track), name: fileName }, fileName, nth(index + 1));
        if (outcome.status !== 'rendered') return outcome;
        done.push({ trackId: idOf(track), name, ...(track.color ? { colour: track.color } : {}), fileName, made: outcome });
    }
    // What is wrong with the song is wrong in each file of it: said once.
    const notes = [...new Set([song, ...done.map((file) => file.made)].flatMap((file) => file.notes))];
    return { status: 'rendered', song: { fileName: songFile, made: song }, tracks: done, notes };
}

/** The most bytes of a file that are in memory at once while it is packed. */
const PIECE = 4 * 1024 * 1024;
/** The most a zip without its 64-bit parts holds, with room for its lists. */
const ZIP_LIMIT = 4 * 1024 ** 3 - 1024 ** 2;

/** Files in one zip, in a folder named `folder`, or in none (`''`). Sound hardly packs, so it lies there as it is. */
export async function zipOf(folder: string, files: ReadonlyArray<{ fileName: string; file: Blob }>): Promise<Blob> {
    if (files.reduce((sum, { file }) => sum + file.size, 0) > ZIP_LIMIT) {
        throw new Error('All files together are more than the 4 GB one download holds. Choose FLAC or fewer bits, or export in the desktop app.');
    }
    const { Zip, ZipPassThrough } = await import('fflate');
    const parts: Blob[] = [];
    let failed: Error | null = null;
    const zip = new Zip((error, bytes) => {
        if (error) failed = error;
        else parts.push(new Blob([bytes]));
    });
    for (const { fileName, file } of files) {
        const entry = new ZipPassThrough(folder ? `${folder}/${fileName}` : fileName);
        zip.add(entry);
        for (let at = 0; at < file.size; at += PIECE) entry.push(new Uint8Array(await file.slice(at, at + PIECE).arrayBuffer()));
        entry.push(new Uint8Array(0), true);
    }
    zip.end();
    if (failed) throw failed as Error;
    return new Blob(parts, { type: 'application/zip' });
}
