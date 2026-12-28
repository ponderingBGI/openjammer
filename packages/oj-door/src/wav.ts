/**
 * Minimal pure-JS WAV decoder for headless `listen` / `export_song` analysis
 * in Node or Bun, where neither Web Audio nor the browser WASM worker exists.
 * Supports PCM 16/24/32-bit, IEEE Float 32-bit, and WAVE_FORMAT_EXTENSIBLE.
 */

export interface DecodedWav {
    rate: number;
    channels: Float32Array[];
}

const FORMAT_PCM = 1;
const FORMAT_IEEE_FLOAT = 3;
const FORMAT_EXTENSIBLE = 0xfffe;

/** Decode a RIFF/WAVE buffer into per-channel float32 samples in [-1, 1]. */
export function decodeWav(bytes: Uint8Array): DecodedWav {
    if (bytes.byteLength < 44) throw new Error('WAV file is too short.');
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const tag = (at: number) =>
        String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);

    if (tag(0) !== 'RIFF' || tag(8) !== 'WAVE') throw new Error('Not a RIFF/WAVE file.');

    let format = 0;
    let channelCount = 0;
    let rate = 0;
    let bitsPerSample = 0;
    let dataOffset = -1;
    let dataSize = 0;

    let offset = 12;
    while (offset + 8 <= bytes.byteLength) {
        const id = tag(offset);
        const size = view.getUint32(offset + 4, true);
        const body = offset + 8;
        if (body + size > bytes.byteLength && id !== 'data') break;
        if (id === 'fmt ') {
            if (size < 16) throw new Error('WAV fmt chunk is truncated.');
            format = view.getUint16(body, true);
            channelCount = view.getUint16(body + 2, true);
            rate = view.getUint32(body + 4, true);
            bitsPerSample = view.getUint16(body + 14, true);
            if (format === FORMAT_EXTENSIBLE && size >= 40) {
                format = view.getUint16(body + 24, true);
            }
        } else if (id === 'data') {
            dataOffset = body;
            dataSize = Math.min(size, bytes.byteLength - body);
            break;
        }
        // Chunks are padded to an even byte boundary.
        offset = body + size + (size & 1);
    }

    if (channelCount < 1 || rate < 1 || dataOffset < 0) {
        throw new Error('WAV file is missing fmt or data chunk.');
    }

    const bytesPerSample = bitsPerSample >> 3;
    const frameSize = bytesPerSample * channelCount;
    if (frameSize < 1) throw new Error(`Unsupported WAV bit depth: ${bitsPerSample}.`);
    const frames = Math.floor(dataSize / frameSize);
    const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));

    if (format === FORMAT_IEEE_FLOAT && bitsPerSample === 32) {
        for (let f = 0; f < frames; f++) {
            const base = dataOffset + f * frameSize;
            for (let c = 0; c < channelCount; c++) {
                channels[c]![f] = view.getFloat32(base + c * 4, true);
            }
        }
    } else if (format === FORMAT_PCM && bitsPerSample === 16) {
        for (let f = 0; f < frames; f++) {
            const base = dataOffset + f * frameSize;
            for (let c = 0; c < channelCount; c++) {
                channels[c]![f] = view.getInt16(base + c * 2, true) / 32768;
            }
        }
    } else if (format === FORMAT_PCM && bitsPerSample === 24) {
        for (let f = 0; f < frames; f++) {
            const base = dataOffset + f * frameSize;
            for (let c = 0; c < channelCount; c++) {
                const at = base + c * 3;
                const b0 = bytes[at]!;
                const b1 = bytes[at + 1]!;
                const b2 = bytes[at + 2]!;
                let value = b0 | (b1 << 8) | (b2 << 16);
                if (value & 0x800000) value |= ~0xffffff;
                channels[c]![f] = value / 8388608;
            }
        }
    } else if (format === FORMAT_PCM && bitsPerSample === 32) {
        for (let f = 0; f < frames; f++) {
            const base = dataOffset + f * frameSize;
            for (let c = 0; c < channelCount; c++) {
                channels[c]![f] = view.getInt32(base + c * 4, true) / 2147483648;
            }
        }
    } else {
        throw new Error(`Unsupported WAV format=${format} bits=${bitsPerSample}.`);
    }

    return { rate, channels };
}
