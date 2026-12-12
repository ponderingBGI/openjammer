/**
 * A small WebSocket client over `node:net`, for tests that talk to a real
 * `oj serve --ws` from Vitest. The jsdom environment replaces Node's own
 * `WebSocket` with one whose events do not cross into Node's event target, so
 * the integration test brings this instead: text frames, close and ping, which
 * is all the engine's door speaks (`core/oj/src/ws.rs`).
 */

import { randomBytes } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import type { SocketLike } from '../CoreSession';

export class NodeSocket implements SocketLike {
    readyState = 0;
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    private readonly tcp: Socket;
    private buffer = Buffer.alloc(0);
    private opened = false;

    constructor(url: string) {
        const { hostname, port } = new URL(url);
        const key = randomBytes(16).toString('base64');
        this.tcp = connect(Number(port), hostname, () => {
            this.tcp.write(
                `GET / HTTP/1.1\r\nHost: ${hostname}:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
                `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
            );
        });
        this.tcp.on('data', (chunk: Buffer) => this.take(chunk));
        this.tcp.on('error', (error) => this.onerror?.(error));
        this.tcp.on('close', () => {
            this.readyState = 3;
            this.onclose?.({});
        });
    }

    private take(chunk: Buffer): void {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        if (!this.opened) {
            const end = this.buffer.indexOf('\r\n\r\n');
            if (end < 0) return;
            const head = this.buffer.subarray(0, end).toString();
            this.buffer = this.buffer.subarray(end + 4);
            if (!head.startsWith('HTTP/1.1 101')) {
                this.tcp.destroy();
                return;
            }
            this.opened = true;
            this.readyState = 1;
            this.onopen?.({});
        }
        for (;;) {
            if (this.buffer.length < 2) return;
            const opcode = this.buffer[0]! & 0x0f;
            let length = this.buffer[1]! & 0x7f;
            let at = 2;
            if (length === 126) {
                if (this.buffer.length < 4) return;
                length = this.buffer.readUInt16BE(2);
                at = 4;
            } else if (length === 127) {
                if (this.buffer.length < 10) return;
                length = Number(this.buffer.readBigUInt64BE(2));
                at = 10;
            }
            if (this.buffer.length < at + length) return;
            const payload = this.buffer.subarray(at, at + length);
            this.buffer = this.buffer.subarray(at + length);
            if (opcode === 1) this.onmessage?.({ data: payload.toString('utf8') });
            else if (opcode === 9) this.frame(10, payload);
            else if (opcode === 8) this.tcp.end();
        }
    }

    private frame(opcode: number, payload: Buffer): void {
        const mask = randomBytes(4);
        // Past 65,535 bytes the length takes eight bytes: two would cut it short.
        let head: Buffer;
        if (payload.length < 126) head = Buffer.from([0x80 | opcode, 0x80 | payload.length]);
        else if (payload.length < 0x10000) head = Buffer.from([0x80 | opcode, 0x80 | 126, payload.length >> 8, payload.length & 0xff]);
        else {
            head = Buffer.alloc(10);
            head[0] = 0x80 | opcode;
            head[1] = 0x80 | 127;
            head.writeBigUInt64BE(BigInt(payload.length), 2);
        }
        const masked = Buffer.from(payload.map((byte, i) => byte ^ mask[i % 4]!));
        this.tcp.write(Buffer.concat([head, mask, masked]));
    }

    send(data: string): void {
        this.frame(1, Buffer.from(data, 'utf8'));
    }

    close(): void {
        if (this.readyState >= 2) return;
        this.readyState = 2;
        this.frame(8, Buffer.alloc(0));
        this.tcp.end();
    }
}
