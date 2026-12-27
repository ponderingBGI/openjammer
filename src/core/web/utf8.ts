/**
 * UTF-8 both ways, with no `TextEncoder` or `TextDecoder`: an AudioWorklet's
 * global scope has neither, in Chromium, Firefox and WebKit alike, and the
 * engine in a page talks in UTF-8 text there. Where the real ones exist they
 * are used.
 */

type Encoder = { encode(text: string): Uint8Array };
type Decoder = { decode(bytes: Uint8Array): string };

const NativeEncoder = (globalThis as { TextEncoder?: new () => Encoder }).TextEncoder;
const NativeDecoder = (globalThis as { TextDecoder?: new () => Decoder }).TextDecoder;
const encoder = NativeEncoder ? new NativeEncoder() : null;
const decoder = NativeDecoder ? new NativeDecoder() : null;

/** `text` as UTF-8 bytes. A lone surrogate becomes U+FFFD, as `TextEncoder` makes it. */
export function encodeUtf8(text: string): Uint8Array {
    if (encoder) return encoder.encode(text);
    return encodeUtf8Plain(text);
}

/** UTF-8 bytes as text. A broken sequence becomes U+FFFD, as `TextDecoder` reads it. */
export function decodeUtf8(bytes: Uint8Array): string {
    if (decoder) return decoder.decode(bytes);
    return decodeUtf8Plain(bytes);
}

const DECODE_CHUNK = 4096;

/** {@link encodeUtf8} without the platform's encoder: exported for tests. */
export function encodeUtf8Plain(text: string): Uint8Array {
    const len = text.length;
    if (len === 0) return new Uint8Array(0);
    let out = new Uint8Array(len);
    let at = 0;
    const ensure = (extra: number) => {
        if (at + extra <= out.length) return;
        const grown = new Uint8Array(Math.max(out.length * 2, at + extra + 64));
        grown.set(out.subarray(0, at));
        out = grown;
    };
    for (let i = 0; i < len; i++) {
        let code = text.charCodeAt(i);
        if (code < 0x80) {
            ensure(1);
            out[at++] = code;
            continue;
        }
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
                i++;
            }
        }
        if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
        if (code < 0x800) {
            ensure(2);
            out[at++] = 0xc0 | (code >> 6);
            out[at++] = 0x80 | (code & 0x3f);
        } else if (code < 0x10000) {
            ensure(3);
            out[at++] = 0xe0 | (code >> 12);
            out[at++] = 0x80 | ((code >> 6) & 0x3f);
            out[at++] = 0x80 | (code & 0x3f);
        } else {
            ensure(4);
            out[at++] = 0xf0 | (code >> 18);
            out[at++] = 0x80 | ((code >> 12) & 0x3f);
            out[at++] = 0x80 | ((code >> 6) & 0x3f);
            out[at++] = 0x80 | (code & 0x3f);
        }
    }
    return at === out.length ? out : out.slice(0, at);
}

/**
 * {@link decodeUtf8} without the platform's decoder: the decoder of the
 * Encoding Standard, so a broken sequence reads as `TextDecoder` reads it.
 * Exported for tests.
 */
export function decodeUtf8Plain(bytes: Uint8Array): string {
    const len = bytes.length;
    if (len === 0) return '';
    let out = '';
    let code = 0;
    let needed = 0;
    let seen = 0;
    let lower = 0x80;
    let upper = 0xbf;
    for (let i = 0; i < len; i++) {
        const byte = bytes[i]!;
        if (needed === 0) {
            if (byte < 0x80) {
                const start = i;
                const limit = start + DECODE_CHUNK < len ? start + DECODE_CHUNK : len;
                let end = start + 1;
                while (end < limit && bytes[end]! < 0x80) end++;
                out += String.fromCharCode.apply(null, bytes.subarray(start, end) as unknown as number[]);
                i = end - 1;
                continue;
            }
            if (byte >= 0xc2 && byte <= 0xdf) {
                needed = 1;
                code = byte & 0x1f;
            } else if (byte >= 0xe0 && byte <= 0xef) {
                if (byte === 0xe0) lower = 0xa0;
                if (byte === 0xed) upper = 0x9f;
                needed = 2;
                code = byte & 0x0f;
            } else if (byte >= 0xf0 && byte <= 0xf4) {
                if (byte === 0xf0) lower = 0x90;
                if (byte === 0xf4) upper = 0x8f;
                needed = 3;
                code = byte & 0x07;
            } else out += '\ufffd';
            continue;
        }
        if (byte < lower || byte > upper) {
            // The sequence broke here: one U+FFFD for it, and this byte is read again.
            code = needed = seen = 0;
            lower = 0x80;
            upper = 0xbf;
            out += '\ufffd';
            i--;
            continue;
        }
        lower = 0x80;
        upper = 0xbf;
        code = (code << 6) | (byte & 0x3f);
        if (++seen === needed) {
            out += String.fromCodePoint(code);
            code = needed = seen = 0;
        }
    }
    if (needed) out += '\ufffd';
    // A byte order mark at the start is not text, as `TextDecoder` reads it.
    return out.startsWith('\ufeff') ? out.slice(1) : out;
}
