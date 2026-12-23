/**
 * A picture for a `pixels` line, written as `oj serve` writes it
 * (`core/oj/src/serve.rs`, `pixels`), for the door of the engine in a page.
 * It runs on the audio thread, which has no `btoa`, so base64 is written
 * here; only the pixels kept are read, so a large picture costs what the
 * small one does.
 */

/** The longest side of a picture `pixels` gives when none is asked for, and the most that may be (as `oj serve`). */
const PIXELS_SIDE = 256;
const PIXELS_MOST = 1024;

/**
 * The answer to `pixels <node.port> [side]` as a served engine gives it
 * (`core/oj/src/serve.rs`, `pixels`): the size and the pixels in base64, a
 * picture longer than `side` (256 when not said) made smaller by leaving
 * pixels out. `oj-web` says only the size, and holds the pixels aside; or it
 * says `elsewhere`, and the page's other engine is to be asked.
 */
export function pixelsAnswer(engine: { say(text: string): string; pixels(): Uint8Array }, line: string): string {
    const refusal = (why: string) => `why ${why}\nrefused`;
    const [, ref = '', side] = line.trim().split(/\s+/);
    const most = side === undefined ? PIXELS_SIDE : /^\+?\d+$/.test(side) ? Number(side) : 0;
    if (!(most >= 1 && most <= PIXELS_MOST)) return refusal(`the longest side is a number from 1 to ${PIXELS_MOST}`);
    const answer = engine.say(`pixels ${ref}`);
    if (!answer.endsWith('\nok') || ELSEWHERE.test(answer)) return answer;
    const size = /^pixels \S+ (\d+)x(\d+)$/m.exec(answer);
    const width = Number(size?.[1]);
    const height = Number(size?.[2]);
    if (size && (!width || !height)) return `pixels ${ref} 0x0\nok`;
    const rgba = engine.pixels();
    if (!size || rgba.length < width * height * 4) return refusal(`${ref} does not hold a picture that can be shown`);
    const small = shrinkPicture(rgba, width, height, most);
    return `pixels ${ref} ${small.width}x${small.height} ${base64(small.rgba)}\nok`;
}

/** The answer of an engine whose pictures another one makes. */
export const ELSEWHERE = /^pixels \S+ elsewhere\nok$/;

/**
 * The picture made smaller by leaving pixels out, as a served engine does:
 * one pixel in every `by` across and down, from the top left, where `by` is
 * the longest side over `most`, rounded up. A picture no longer than `most`
 * is kept whole. Four bytes a pixel, rows from the top.
 */
export function shrinkPicture(rgba: Uint8Array, width: number, height: number, most: number): { width: number; height: number; rgba: Uint8Array } {
    const by = Math.max(1, Math.ceil(Math.max(width, height) / most));
    if (by === 1) return { width, height, rgba: rgba.subarray(0, width * height * 4) };
    const wide = Math.ceil(width / by);
    const high = Math.ceil(height / by);
    const small = new Uint8Array(wide * high * 4);
    let to = 0;
    for (let y = 0; y < high; y++) {
        for (let x = 0; x < wide; x++) {
            const at = (y * by * width + x * by) * 4;
            small[to++] = rgba[at]!;
            small[to++] = rgba[at + 1]!;
            small[to++] = rgba[at + 2]!;
            small[to++] = rgba[at + 3]!;
        }
    }
    return { width: wide, height: high, rgba: small };
}

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const CODES = Uint8Array.from(ALPHABET, (c) => c.charCodeAt(0));
const PAD = '='.charCodeAt(0);
/** How many characters are made into a string at once (a call's arguments are limited). */
const CHUNK = 0x8000;

/** Bytes in standard base64, padded, as `oj serve` writes them. */
function base64(bytes: Uint8Array): string {
    const out = new Uint8Array(Math.ceil(bytes.length / 3) * 4);
    let to = 0;
    let at = 0;
    for (; at + 2 < bytes.length; at += 3) {
        const n = (bytes[at]! << 16) | (bytes[at + 1]! << 8) | bytes[at + 2]!;
        out[to++] = CODES[n >> 18]!;
        out[to++] = CODES[(n >> 12) & 63]!;
        out[to++] = CODES[(n >> 6) & 63]!;
        out[to++] = CODES[n & 63]!;
    }
    const left = bytes.length - at;
    if (left) {
        const n = (bytes[at]! << 16) | (left === 2 ? bytes[at + 1]! << 8 : 0);
        out[to++] = CODES[n >> 18]!;
        out[to++] = CODES[(n >> 12) & 63]!;
        out[to++] = left === 2 ? CODES[(n >> 6) & 63]! : PAD;
        out[to++] = PAD;
    }
    const parts: string[] = [];
    for (let i = 0; i < out.length; i += CHUNK) parts.push(String.fromCharCode(...out.subarray(i, i + CHUNK)));
    return parts.join('');
}
