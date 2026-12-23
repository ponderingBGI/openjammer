/**
 * What an output that is no picture holds (a workflow's video, sound or other
 * file), read as bytes: which file it holds now (`hash <node.port>`), and the
 * bytes of a result of the patch (`fetch <hash>`).
 */

import type { CoreSession } from './CoreSession';
import { fetchBlob } from './coreSamples';

/** The hash of the bytes an output holds, or null when it holds none. */
export async function heldFile(session: Pick<CoreSession, 'request'>, ref: string): Promise<string | null> {
    const answer = await session.request(`hash ${ref}`);
    const said = answer.ok ? answer.lines.find((line) => line.head === 'hash')?.rest.split(' ')[1] : undefined;
    return said && said !== '-' ? said : null;
}

/** The media type of a video or picture file, by its first bytes. */
export function mediaType(bytes: Uint8Array): string {
    const word = (at: number, length: number) => String.fromCharCode(...bytes.slice(at, at + length));
    if (word(4, 4) === 'ftyp') return word(8, 2) === 'qt' ? 'video/quicktime' : 'video/mp4';
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'video/webm';
    if (word(0, 4) === 'GIF8') return 'image/gif';
    if (word(0, 4) === 'RIFF' && word(8, 4) === 'WEBP') return 'image/webp';
    return 'application/octet-stream';
}

/** How often, and how far apart, a result that could not be read is asked for again: it is written a moment after its job is done. */
const TRIES = 8;
const AGAIN_MS = 500;

/** The bytes of a result, or null when they are not here; `live` says whether anybody still waits. */
export async function resultBytes(session: CoreSession, hash: string, live: () => boolean = () => true): Promise<Uint8Array | null> {
    for (let left = TRIES; left > 0 && live(); left--) {
        const bytes = await fetchBlob(session, hash);
        if (bytes) return bytes;
        await new Promise((done) => setTimeout(done, AGAIN_MS));
    }
    return null;
}
