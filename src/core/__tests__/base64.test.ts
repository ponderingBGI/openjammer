import { afterEach, describe, expect, it, vi } from 'vitest';

const bytes = Uint8Array.from({ length: 70_000 }, (_, i) => (i * 31) & 255);

/** The module as a browser finds it that can, or cannot, do base64 itself. */
async function fresh(native: boolean) {
    vi.resetModules();
    const own = { to: Object.getOwnPropertyDescriptor(Uint8Array.prototype, 'toBase64'), from: Object.getOwnPropertyDescriptor(Uint8Array, 'fromBase64') };
    if (!native) {
        Reflect.deleteProperty(Uint8Array.prototype, 'toBase64');
        Reflect.deleteProperty(Uint8Array, 'fromBase64');
    }
    restore = () => {
        if (own.to) Object.defineProperty(Uint8Array.prototype, 'toBase64', own.to);
        if (own.from) Object.defineProperty(Uint8Array, 'fromBase64', own.from);
    };
    return import('../base64');
}
let restore = () => {};
afterEach(() => restore());

describe('base64', () => {
    it.each([true, false])('is the same there and back, done by the browser itself: %s', async (native) => {
        const { toBase64, fromBase64 } = await fresh(native);
        expect(toBase64(bytes)).toBe(btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')));
        expect(fromBase64(toBase64(bytes))).toEqual(bytes);
        expect(toBase64(bytes.subarray(1, 3))).toBe(btoa(String.fromCharCode(31, 62)));
        expect(() => fromBase64('no base64!')).toThrow();
        expect(fromBase64('')).toHaveLength(0);
    });
});
