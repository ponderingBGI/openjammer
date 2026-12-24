/**
 * Bytes as base64 and back, as the engine's lines carry them. The browser does
 * it itself where it can (Chromium 140, Firefox 133, Safari 18.2): letter by
 * letter in the page, a song of 57 MB held the page up for three seconds.
 */

interface Native {
    toBase64?(): string;
}

const native = Uint8Array as { fromBase64?: (text: string) => Uint8Array<ArrayBuffer> };

/** Base64 of some bytes. */
export function toBase64(bytes: Uint8Array): string {
    const { toBase64: own } = bytes as Native;
    if (own) return own.call(bytes);
    let binary = '';
    // In chunks, so a large piece does not blow the stack.
    for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(binary);
}

/** The bytes of some base64. Throws when it is none. */
export function fromBase64(text: string): Uint8Array<ArrayBuffer> {
    if (native.fromBase64) return native.fromBase64(text);
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
