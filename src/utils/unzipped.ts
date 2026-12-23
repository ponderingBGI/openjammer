/**
 * A dropped zip is the folder it holds: what is in it stands beside the other
 * files, each at its path under the zip's name (`Dexed.zip/Dexed.clap`).
 */

import type { Dropped } from './droppedFiles';

/** More than this unpacked is not read into the page. */
const MOST = 1024 ** 3;

async function inside({ path, file }: Dropped): Promise<Dropped[] | null> {
    const { unzip } = await import('fflate');
    const zip = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
    if (!zip) return null;
    let size = 0;
    const files = await new Promise<Record<string, Uint8Array> | null>((done) => {
        unzip(zip, {
            filter: ({ name, originalSize }) => {
                // Folders, and the hidden files and shadows a system adds.
                if (/[\\/]$/.test(name) || name.split(/[\\/]/).some((step) => step.startsWith('.') || step === '__MACOSX')) return false;
                size += originalSize;
                return size <= MOST;
            },
        }, (error, found) => done(error ? null : found));
    });
    if (!files || size > MOST) return null;
    return Object.entries(files).map(([name, bytes]) => {
        const steps = name.split(/[\\/]/);
        return { path: `${path}/${steps.join('/')}`, file: new File([bytes.slice()], steps.at(-1)!) };
    });
}

/** Dropped files, with each zip opened; one that cannot be read stays the file it is. */
export async function unzipped(dropped: readonly Dropped[]): Promise<Dropped[]> {
    const all = await Promise.all(dropped.map(async (one) => (/\.zip$/i.test(one.path) ? (await inside(one)) ?? [one] : [one])));
    return all.flat();
}
