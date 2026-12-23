import { describe, expect, it } from 'vitest';
import { waitForIce } from '../webrtcIce';

/** A peer connection that only gathers: its state, and the events `waitForIce` listens to. */
class Gatherer extends EventTarget {
    iceGatheringState: RTCIceGatheringState = 'gathering';
    signalingState: RTCSignalingState = 'stable';
    listening = 0;

    override addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void {
        this.listening += 1;
        super.addEventListener(type, listener, options);
    }

    override removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void {
        this.listening -= 1;
        super.removeEventListener(type, listener, options);
    }

    complete(): void {
        this.iceGatheringState = 'complete';
        this.dispatchEvent(new Event('icegatheringstatechange'));
    }

    close(): void {
        this.signalingState = 'closed';
        this.dispatchEvent(new Event('signalingstatechange'));
    }
}

const asPeer = (gatherer: Gatherer) => gatherer as unknown as RTCPeerConnection;

describe('waitForIce', () => {
    it('resolves once gathering completes, counting the candidates that failed, and stops listening', async () => {
        const pc = new Gatherer();
        const waited = waitForIce(asPeer(pc), 1000, new AbortController().signal);
        pc.dispatchEvent(new Event('icecandidateerror'));
        pc.complete();
        await expect(waited).resolves.toEqual({ candidateErrorCount: 1, timedOut: false });
        expect(pc.listening).toBe(0);
    });

    it('gives up waiting after its time, with what it has', async () => {
        const pc = new Gatherer();
        await expect(waitForIce(asPeer(pc), 5, new AbortController().signal)).resolves.toEqual({ candidateErrorCount: 0, timedOut: true });
        expect(pc.listening).toBe(0);
    });

    it('is refused when cancelled, before or during, and when the connection closes', async () => {
        const before = new AbortController();
        before.abort();
        await expect(waitForIce(asPeer(new Gatherer()), 1000, before.signal)).rejects.toMatchObject({ code: 'ICE_GATHERING_ABORTED' });

        const during = new AbortController();
        const pc = new Gatherer();
        const waited = waitForIce(asPeer(pc), 1000, during.signal);
        during.abort();
        await expect(waited).rejects.toMatchObject({ code: 'ICE_GATHERING_ABORTED' });
        expect(pc.listening).toBe(0);

        const closing = new Gatherer();
        const closed = waitForIce(asPeer(closing), 1000, new AbortController().signal);
        closing.close();
        await expect(closed).rejects.toMatchObject({ code: 'ICE_GATHERING_ABORTED' });
    });

    it('resolves at once when gathering is already complete', async () => {
        const pc = new Gatherer();
        pc.iceGatheringState = 'complete';
        await expect(waitForIce(asPeer(pc), 1000, new AbortController().signal)).resolves.toEqual({ candidateErrorCount: 0, timedOut: false });
    });
});
