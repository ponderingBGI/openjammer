/**
 * The song for another program, made of the files of its tracks
 * (`trackFiles.ts`). As a DAWproject, Bitwig Studio, Studio One and Cubase open
 * it as a project of their own: each track plays its file, and its notes or
 * clips lie muted under it. Pro Tools and Ableton Live read no such project.
 * For them the files of the tracks have a MIDI file with the tempo beside them.
 */

import { keptBytes } from '../../core/audition';
import type { CoreSession } from '../../core/CoreSession';
import { parseBlobRef } from '../../core/coreLive';
import type { Rendered } from '../../core/coreRender';
import { asWav } from '../../core/coreSamples';
import { DRUM_KITS } from '../../core/recorded';
import type { Arrangement, AudioSource } from '../../song/types';
import { writeDawproject } from '../../song/files/writeDawproject';
import { writeMidiFile } from '../../song/files/writeMidi';

/** A file to hand over: where it lies on this computer, for the app to copy it, or its bytes. */
export type Kept = string | Blob;
export interface Handed {
    fileName: string;
    file: Kept;
}

/** The song's notes with its tempo, its meter and its marks, if anything in it plays a note. */
export function midiOf(song: Arrangement, session: CoreSession | undefined): Blob | undefined {
    const kind = (node: string) => session?.patch.nodes.get(node)?.kind ?? '';
    const bytes = writeMidiFile(song, ({ ref }) => DRUM_KITS.has(kind(ref)) || kind(ref) === 'audio.drums');
    return bytes && new Blob([bytes], { type: 'audio/midi' });
}

const isWav = (bytes: Uint8Array): boolean => String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF';

/**
 * The sounds the song's clips play, by their source, and the names of those
 * that are not to be had. The app copies one that lies beside the patch from
 * there: `beside` is a render, which lies there too.
 */
async function soundsOf(song: Arrangement, session: CoreSession, beside?: Rendered): Promise<{ sounds: Map<string, Kept>; missing: string[] }> {
    const here = new Set(beside ? (await session.blobs())?.filter(({ where }) => where === 'here').map(({ hash }) => hash) : []);
    const played = new Set(song.tracks.flatMap((track) => (track.aside ? [] : track.clips.map(({ sourceId }) => sourceId))));
    const sounds = new Map<string, Kept>();
    const missing: string[] = [];
    for (const source of Object.values(song.sources ?? {}).filter((one): one is AudioSource => one.kind === 'audio' && played.has(one.id))) {
        const { hash, name = '' } = parseBlobRef(source.blob ?? '') ?? {};
        if (hash && beside && here.has(hash) && /\.wav$/i.test(name)) sounds.set(source.id, beside.path.slice(0, -beside.hash.length) + hash);
        else {
            const bytes = hash ? await keptBytes(session, hash) : null;
            // Another program is given WAV files, whatever the sound came in as.
            const made = bytes?.length ? isWav(bytes) ? { bytes } : await asWav(bytes, source.name) : '';
            if (typeof made !== 'string') sounds.set(source.id, new Blob([made.bytes.slice()], { type: 'audio/wav' }));
            else missing.push(source.name);
        }
    }
    return { sounds, missing };
}

/** The files a DAWproject of the song is a zip of, and the names of the sounds that are not in it. */
export async function projectOf(
    song: Arrangement,
    session: CoreSession,
    stems: ReadonlyArray<{ trackId: string; rendered: Rendered; file: Kept }>,
    beside?: Rendered,
): Promise<{ files: Handed[]; missing: string[] }> {
    const { sounds, missing } = await soundsOf(song, session, beside);
    const packed = writeDawproject<Kept>(song, {
        sounds,
        stems: new Map(stems.map(({ trackId, file, rendered: { frames, rate, channels } }) => [trackId, { file, frames, sampleRate: rate, channels }])),
        version: typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : '0.0.0-dev',
    });
    return { files: packed.map((one) => ({ fileName: one.path, file: 'words' in one ? new Blob([one.words], { type: 'text/xml' }) : one.sound })), missing };
}
