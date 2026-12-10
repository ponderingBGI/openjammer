/**
 * A `MessagePort` dressed as the WebSocket `CoreSession` talks over
 * (`SocketLike`): text one way and the other, opened at once, closed by
 * either end. The other end is a door of the engine in this page
 * (`webDoor.ts`); `null` on the port says this end closed.
 */

import type { SocketFactory, SocketLike } from '../CoreSession';

const OPEN = 1;
const CLOSED = 3;

/** The parts of a `MessagePort` this uses, so a test can hand in a `MessageChannel`'s. */
export interface PortLike {
    postMessage(message: unknown, transfer?: Transferable[]): void;
    onmessage: ((event: MessageEvent) => void) | null;
    start?(): void;
    close(): void;
}

export class PortSocket implements SocketLike {
    readyState = 0;
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;

    private readonly port: PortLike;

    /**
     * @param port this end of the channel
     * @param ended resolves (with why) when the engine behind the port is gone,
     *   so the session hears its socket close
     */
    constructor(port: PortLike, ended?: Promise<string>) {
        this.port = port;
        port.onmessage = (event: MessageEvent) => {
            if (this.readyState !== OPEN) return;
            this.onmessage?.({ data: event.data });
        };
        port.start?.();
        // Open on the next turn, as a socket does: the session sets its handlers first.
        setTimeout(() => {
            if (this.readyState !== 0) return;
            this.readyState = OPEN;
            this.onopen?.({});
        }, 0);
        void ended?.then(() => this.ended());
    }

    send(data: string): void {
        if (this.readyState !== OPEN) throw new Error('the engine in this page is not open');
        this.port.postMessage(data);
    }

    close(): void {
        if (this.readyState === CLOSED) return;
        try {
            this.port.postMessage(null);
        } catch {
            // The other end is gone already.
        }
        this.ended();
    }

    private ended(): void {
        if (this.readyState === CLOSED) return;
        this.readyState = CLOSED;
        this.port.close();
        this.onclose?.({});
    }
}

/**
 * The socket factory for `CoreSession` that opens a new channel to the engine
 * for each connection: `connect` hands the far end to the engine.
 */
export function portSocketFactory(connect: (port: MessagePort) => void, ended?: Promise<string>): SocketFactory {
    return () => {
        const channel = new MessageChannel();
        connect(channel.port2);
        return new PortSocket(channel.port1, ended);
    };
}
