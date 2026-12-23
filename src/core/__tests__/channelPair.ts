import type { PeerChannel } from '../coreRemoteChannel';

/** Two channels joined to each other in memory, as two linked pages would be. */
export function channelPair(): [PeerChannel, PeerChannel] {
    const make = (): PeerChannel & { other?: PeerChannel; closed: boolean } => ({
        onmessage: null,
        onclose: null,
        closed: false,
        send(text) {
            const other = this.other as (PeerChannel & { closed: boolean }) | undefined;
            if (this.closed || !other || other.closed) return;
            setTimeout(() => {
                if (!other.closed) other.onmessage?.(text);
            }, 0);
        },
        close() {
            if (this.closed) return;
            this.closed = true;
            const other = this.other as (PeerChannel & { closed: boolean }) | undefined;
            setTimeout(() => {
                if (other && !other.closed) {
                    other.closed = true;
                    other.onclose?.();
                }
            }, 0);
        },
        drain: () => Promise.resolve(),
    });
    const a = make();
    const b = make();
    a.other = b;
    b.other = a;
    return [a, b];
}
