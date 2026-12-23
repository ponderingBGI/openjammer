/**
 * A stand-in for an OpenAI-compatible images endpoint (`POST /v1/images/generations`,
 * and `POST /v1/images/edits` with pictures in, as multipart form data),
 * on 127.0.0.1, for `picture.openai` without the network: it answers as
 * `core/oj/tests/pictures.rs` has the service answer. The picture is a small
 * landscape whose colours follow the words, so two prompts give two pictures.
 *
 * - `Authorization: Bearer sk-test` is the key it takes; any other is HTTP 401.
 * - A prompt with `credit` in it is HTTP 429 (no credit left); an empty one is HTTP 400.
 * - `delayMs` holds every answer that long, so a test can see a job running.
 * - `keys` keeps the Authorization header of every request (`null` when it had none),
 *   so a test sees which key went where.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { deflateSync } from 'node:zlib';

export interface StandIn {
    url: string;
    /** The JSON bodies it was sent, oldest first; an edit as its fields, with `images` the number of pictures. */
    seen: Array<Record<string, unknown>>;
    /** The Authorization header of every request, oldest first: `null` when it had none. */
    keys: Array<string | null>;
    close(): Promise<void>;
}

const CRC = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(bytes: Uint8Array): number {
    let c = 0xffffffff;
    for (const byte of bytes) c = CRC[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Buffer {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'ascii');
    const body = Buffer.concat([head.subarray(4), Buffer.from(data)]);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(crc32(body), 0);
    return Buffer.concat([head.subarray(0, 4), body, tail]);
}

/** An RGBA PNG of the pixels. */
function encodePng(width: number, height: number, rgba: Uint8Array): Buffer {
    const header = Buffer.alloc(13);
    header.writeUInt32BE(width, 0);
    header.writeUInt32BE(height, 4);
    header[8] = 8;
    header[9] = 6;
    const raw = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) {
        raw[y * (width * 4 + 1)] = 0;
        Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
    }
    return Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk('IHDR', header),
        chunk('IDAT', deflateSync(raw)),
        chunk('IEND', new Uint8Array()),
    ]);
}

function hashOf(text: string): number {
    let hash = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) hash = Math.imul(hash ^ text.charCodeAt(i), 0x01000193);
    return hash >>> 0;
}

function hsl(h: number, s: number, l: number): [number, number, number] {
    const k = (n: number) => (n + h / 30) % 12;
    const a = s * Math.min(l, 1 - l);
    const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
    return [f(0) * 255, f(8) * 255, f(4) * 255];
}

/** A landscape for the words: a sky, a sun and two hills, in colours the words choose. */
function landscape(words: string, width: number, height: number): Uint8Array {
    const seed = hashOf(words);
    const hue = seed % 360;
    const sunX = 0.25 + ((seed >>> 9) % 50) / 100;
    const sunY = 0.22 + ((seed >>> 17) % 20) / 100;
    const rgba = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const u = x / width;
            const v = y / height;
            let [r, g, b] = hsl((hue + 200 * v) % 360, 0.55, 0.78 - 0.3 * v);
            const sun = Math.hypot((u - sunX) * (width / height), v - sunY);
            if (sun < 0.09) [r, g, b] = hsl((hue + 40) % 360, 0.9, 0.82);
            else if (sun < 0.2) {
                const glow = (0.2 - sun) / 0.11;
                const [sr, sg, sb] = hsl((hue + 40) % 360, 0.9, 0.8);
                r += (sr - r) * glow * 0.35;
                g += (sg - g) * glow * 0.35;
                b += (sb - b) * glow * 0.35;
            }
            const far = 0.62 + 0.06 * Math.sin(u * 7 + (seed % 7)) + 0.03 * Math.sin(u * 19);
            const near = 0.78 + 0.07 * Math.sin(u * 4.3 + 2 + (seed % 5)) + 0.02 * Math.sin(u * 23);
            if (v > near) [r, g, b] = hsl((hue + 120) % 360, 0.35, 0.24 + 0.08 * (1 - v));
            else if (v > far) [r, g, b] = hsl((hue + 150) % 360, 0.3, 0.42);
            const at = (y * width + x) * 4;
            rgba[at] = r;
            rgba[at + 1] = g;
            rgba[at + 2] = b;
            rgba[at + 3] = 255;
        }
    }
    return rgba;
}

function body(request: IncomingMessage): Promise<Buffer> {
    return new Promise((resolve) => {
        const pieces: Buffer[] = [];
        request.on('data', (piece: Buffer) => pieces.push(piece));
        request.on('end', () => resolve(Buffer.concat(pieces)));
    });
}

/** The text fields of a multipart form, and how many files named `image[]` or `image` it holds.
 *  The form is split as bytes (a file part is not text); each text field is read as UTF-8, as the worker writes it. */
function formFields(form: Buffer): Record<string, unknown> {
    const fields: Record<string, unknown> = { images: 0 };
    for (const part of form.toString('latin1').split(/\r\n--[^\r\n]*/)) {
        const named = /name="([^"]+)"(; filename="[^"]*")?/.exec(part);
        if (!named) continue;
        if (named[2]) fields.images = (fields.images as number) + 1;
        else fields[named[1]!] = Buffer.from(part.slice(part.indexOf('\r\n\r\n') + 4), 'latin1').toString('utf8');
    }
    return fields;
}

/** Start the stand-in. Pictures are half the asked size, at most 768 px, to stay quick. */
export async function startImagesStandIn(options: { delayMs?: number } = {}): Promise<StandIn> {
    const seen: StandIn['seen'] = [];
    const keys: StandIn['keys'] = [];
    const answer = async (request: IncomingMessage, response: ServerResponse) => {
        const send = (status: number, value: unknown) => {
            response.writeHead(status, { 'Content-Type': 'application/json', Connection: 'close' });
            response.end(JSON.stringify(value));
        };
        keys.push(request.headers.authorization ?? null);
        const edit = request.url === '/v1/images/edits';
        if (request.method !== 'POST' || (request.url !== '/v1/images/generations' && !edit)) return send(404, { error: { message: 'not here' } });
        const sent = await body(request);
        const json = edit ? formFields(sent) : JSON.parse(sent.toString('utf8') || '{}') as Record<string, unknown>;
        seen.push(json);
        if (options.delayMs) await new Promise((resolve) => setTimeout(resolve, options.delayMs));
        if (request.headers.authorization !== 'Bearer sk-test') return send(401, { error: { message: 'Incorrect API key provided.', type: 'invalid_request_error' } });
        const prompt = String(json.prompt ?? '');
        // As the service: a request with no words is refused.
        if (!prompt.trim()) return send(400, { error: { message: 'Invalid prompt: the prompt is empty.' } });
        if (prompt.includes('credit')) return send(429, { error: { message: 'You exceeded your current quota.' } });
        const [w, h] = String(json.size ?? '1024x1024').split('x').map(Number) as [number, number];
        const scale = Math.min(0.5, 768 / Math.max(w, h));
        const [width, height] = [Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale))];
        const png = encodePng(width, height, landscape(prompt, width, height));
        send(200, { created: 1, data: [{ b64_json: png.toString('base64') }] });
    };
    // A fault in the answer ends the request, and does not leave the engine waiting.
    const server: Server = createServer((request, response) => {
        answer(request, response).catch((error: unknown) => response.destroy(error instanceof Error ? error : new Error(String(error))));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    return {
        url: `http://127.0.0.1:${port}/v1`,
        seen,
        keys,
        close: () => new Promise((resolve) => {
            server.closeAllConnections?.();
            server.close(() => resolve());
        }),
    };
}
