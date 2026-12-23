/**
 * A picture file as the engine reads it, as `coreSamples.ts` does for sounds:
 * a PNG or JPEG goes as it is, any other the browser can show (WebP, AVIF, a
 * GIF's first frame, an iPhone's HEIC on a Mac) is written as a PNG.
 */

import { blobName } from './coreLive';

/** The longest side of a PNG written here: what the engine keeps of a picture (`picture_file.rs`). */
const LONGEST = 4096;

/** What the bytes say they are, whatever the file is called. */
const readByEngine = (raw: Uint8Array) =>
    [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff]].some((start) => start.every((byte, n) => raw[n] === byte));

/** The bytes to keep and their name, or why there are none. */
export async function asStill(raw: Uint8Array, fileName: string): Promise<{ bytes: Uint8Array; name: string } | string> {
    const name = blobName(fileName);
    if (readByEngine(raw)) return { bytes: raw, name };
    const blob = new Blob([raw as BlobPart]);
    const shown = await createImageBitmap(blob).catch(() => null);
    if (!shown) return 'this computer cannot read it: save it as a PNG or JPEG';
    const scale = Math.min(1, LONGEST / Math.max(shown.width, shown.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(shown.width * scale));
    canvas.height = Math.max(1, Math.round(shown.height * scale));
    canvas.getContext('2d')?.drawImage(shown, 0, 0, canvas.width, canvas.height);
    shown.close();
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!png) return 'it could not be written as a PNG';
    return { bytes: new Uint8Array(await png.arrayBuffer()), name: `${name.replace(/\.[A-Za-z0-9]+$/, '')}.png` };
}
