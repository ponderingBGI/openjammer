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

/** {@link encodeUtf8} without the platform's encoder: exported for tests. */
export function encodeUtf8Plain(text: string): Uint8Array {
    const out: number[] = [];
    for (let i = 0; i < text.length; i++) {
        let code = text.charCodeAt(i);
        if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
            const next = text.charCodeAt(i + 1);
            if (next >= 0xdc00 && next <= 0xdfff) {
                code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
                i++;
            }
        }
        if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd;
        if (code < 0x80) out.push(code);
        else if (code < 0x800) out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
        else if (code < 0x10000) out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
        else out.push(0xf0 | (code >> 18), 0x80 | ((code >> 12) & 0x3f), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    return Uint8Array.from(out);
}

/**
 * {@link decodeUtf8} without the platform's decoder: the decoder of the
 * Encoding Standard, so a broken sequence reads as `TextDecoder` reads it.
 * Exported for tests.
 */
export function decodeUtf8Plain(bytes: Uint8Array): string {
    let out = '';
    let code = 0;
    let needed = 0;
    let seen = 0;
    let lower = 0x80;
    let upper = 0xbf;
    for (let i = 0; i < bytes.length; i++) {
        const byte = bytes[i]!;
        if (needed === 0) {
            if (byte < 0x80) out += String.fromCharCode(byte);
            else if (byte >= 0xc2 && byte <= 0xdf) {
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
