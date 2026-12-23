/**
 * Gathering a WebRTC peer's ICE candidates without trickle, for the remote link
 * of two pages on two computers (`coreRemoteChannel.ts`). Moved from the old
 * collaboration transport (`collab/transport/ManualWebRTCTransport.ts`).
 */

/** Public STUN is a best-effort default; callers can provide controlled ICE infrastructure. */
export const DEFAULT_ICE: RTCIceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

/** Actionable failure (or degraded-success warning) from non-trickle ICE gathering. */
export class IceGatheringError extends Error {
    readonly code: 'ICE_GATHERING_ABORTED' | 'ICE_GATHERING_NO_CANDIDATES' | 'ICE_GATHERING_TIMEOUT';
    readonly candidateErrorCount: number;

    constructor(
        code: IceGatheringError['code'],
        message: string,
        candidateErrorCount = 0,
    ) {
        super(message);
        this.name = 'IceGatheringError';
        this.code = code;
        this.candidateErrorCount = candidateErrorCount;
    }
}

export interface IceGatheringResult {
    candidateErrorCount: number;
    timedOut: boolean;
}

/**
 * Wait for non-trickle ICE without allowing a blocked STUN server to hang the
 * manual signaling UI forever. Candidate errors are observations, not an
 * immediate terminal failure: host candidates can still support LAN peers.
 */
export function waitForIce(
    pc: RTCPeerConnection,
    timeoutMs: number,
    signal: AbortSignal,
): Promise<IceGatheringResult> {
    if (signal.aborted) {
        return Promise.reject(new IceGatheringError(
            'ICE_GATHERING_ABORTED',
            'ICE gathering was cancelled before it started.',
        ));
    }
    if (pc.iceGatheringState === 'complete') {
        return Promise.resolve({ candidateErrorCount: 0, timedOut: false });
    }

    return new Promise((resolve, reject) => {
        let candidateErrorCount = 0;
        let settled = false;
        const cleanup = () => {
            clearTimeout(timer);
            pc.removeEventListener('icecandidateerror', onCandidateError);
            pc.removeEventListener('icegatheringstatechange', onGatheringStateChange);
            pc.removeEventListener('signalingstatechange', onSignalingStateChange);
            signal.removeEventListener('abort', onAbort);
        };
        const finish = (result: IceGatheringResult) => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve(result);
        };
        const fail = (error: IceGatheringError) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        };
        const onCandidateError = () => {
            candidateErrorCount += 1;
        };
        const onGatheringStateChange = () => {
            if (pc.iceGatheringState === 'complete') {
                finish({ candidateErrorCount, timedOut: false });
            }
        };
        const onSignalingStateChange = () => {
            if (pc.signalingState === 'closed') {
                fail(new IceGatheringError(
                    'ICE_GATHERING_ABORTED',
                    'The peer connection closed while gathering ICE candidates.',
                    candidateErrorCount,
                ));
            }
        };
        const onAbort = () => fail(new IceGatheringError(
            'ICE_GATHERING_ABORTED',
            'ICE gathering was cancelled.',
            candidateErrorCount,
        ));

        const timer = setTimeout(
            () => finish({ candidateErrorCount, timedOut: true }),
            timeoutMs,
        );
        pc.addEventListener('icecandidateerror', onCandidateError);
        pc.addEventListener('icegatheringstatechange', onGatheringStateChange);
        pc.addEventListener('signalingstatechange', onSignalingStateChange);
        signal.addEventListener('abort', onAbort, { once: true });
        // Close the event-registration race if the browser completed gathering
        // between the initial state check and installing the listeners.
        onGatheringStateChange();
        onSignalingStateChange();
    });
}
