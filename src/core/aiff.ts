/**
 * AIFF files, which Ableton Live and Logic record and few browsers read:
 * whole numbers of 8 to 32 bits, either way round, and floats.
 */

/** The first two channels of an AIFF, or null when it is none, or one that is packed. */
export function readAiff(bytes: Uint8Array): { channels: Float32Array[]; rate: number } | null {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const word = (at: number) => String.fromCharCode(...bytes.subarray(at, at + 4));
    if (bytes.length < 12 || word(0) !== 'FORM' || !/^AIF[FC]$/.test(word(8))) return null;
    let said: { count: number; bits: number; rate: number; how: string } | undefined;
    let sound: { from: number; to: number } | undefined;
    for (let at = 12; at + 8 <= bytes.length;) {
        const size = view.getUint32(at + 4);
        const body = at + 8;
        if (word(at) === 'COMM' && body + 18 <= bytes.length) {
            // The rate is a float of 80 bits: a power of two, and 64 bits to go with it.
            const rate = (view.getUint32(body + 10) + view.getUint32(body + 14) / 2 ** 32) * 2 ** ((view.getUint16(body + 8) & 0x7fff) - 16383 - 31);
            said = { count: view.getUint16(body), bits: view.getUint16(body + 6), rate, how: word(8) === 'AIFC' ? word(body + 18) : 'NONE' };
        } else if (word(at) === 'SSND' && body + 8 <= bytes.length) {
            sound = { from: body + 8 + view.getUint32(body), to: Math.min(bytes.length, body + size) };
        }
        at = body + size + (size & 1);
    }
    if (!said || !sound || said.count < 1 || !(said.rate >= 1) || !(said.rate <= 1e6)) return null;
    const { count, bits, how } = said;
    const width = Math.ceil(bits / 8);
    const whole = (little: boolean) => (at: number): number => {
        let value = 0;
        for (let n = 0; n < width; n++) value |= bytes[at + (little ? width - 1 - n : n)]! << (24 - 8 * n);
        return value / 2 ** 31;
    };
    const at = /^fl32$/i.test(how) ? (from: number) => view.getFloat32(from)
        : /^fl64$/i.test(how) ? (from: number) => view.getFloat64(from)
            : how === 'sowt' && width <= 4 ? whole(true)
                : (how === 'NONE' || how === 'twos' || /^in(24|32)$/.test(how)) && width >= 1 && width <= 4 ? whole(false) : null;
    if (!at) return null;
    const step = (/^fl64$/i.test(how) ? 8 : /^fl32$/i.test(how) ? 4 : width);
    const frames = Math.max(0, Math.floor((sound.to - sound.from) / (step * count)));
    return {
        rate: Math.round(said.rate),
        channels: Array.from({ length: Math.min(2, count) }, (_, c) => Float32Array.from({ length: frames }, (_, frame) => at(sound.from + (frame * count + c) * step))),
    };
}
