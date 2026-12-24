/**
 * What lamps show of a picture: each has the part of it above, as the engine
 * sends it (`core/oj/src/light.rs`). Pure.
 */

import type { CorePicture } from './corePictures';

export const LIGHT_SHOW = 'light.show';
export const LAMPS = 'light.out';

/** The widest picture that has a lamp for each pixel, and the lamps of a wider one nobody counted. */
const MOST = 170;
const SOME = 8;

/** The colour of each lamp, 0 to 255, as bright as `level` lets it be. */
export function lampColours(picture: Pick<CorePicture, 'width' | 'height' | 'rgba'>, lamps: number, level: number): string[] {
    const { width, height, rgba } = picture;
    const count = lamps || (width <= MOST ? width : SOME);
    return Array.from({ length: count }, (_, lamp) => {
        const from = Math.floor((lamp * width) / count);
        const to = Math.max(from + 1, Math.floor(((lamp + 1) * width) / count));
        const sum = [0, 0, 0];
        for (let y = 0; y < height; y++) {
            for (let x = from; x < to; x++) {
                const at = (y * width + x) * 4;
                for (const i of [0, 1, 2]) sum[i]! += (rgba[at + i]! * rgba[at + 3]!) / 255;
            }
        }
        return `rgb(${sum.map((all) => Math.round((all / ((to - from) * height)) * level)).join(' ')})`;
    });
}
