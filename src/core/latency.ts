/**
 * How late the sound is, in the bands the Audio settings and the status chip
 * colour by. The one definition of the thresholds (it was the old executor's
 * latency seam).
 */

/** Professional-audio latency bands, worst → best, for the UI's status colour. */
export type LatencyClassification = 'excellent' | 'good' | 'acceptable' | 'poor' | 'bad';

/** Classify a round-trip latency (ms) into a professional-audio band. */
export function classifyLatency(roundTripMs: number): LatencyClassification {
    if (roundTripMs <= 10) return 'excellent';
    if (roundTripMs <= 20) return 'good';
    if (roundTripMs <= 30) return 'acceptable';
    if (roundTripMs <= 50) return 'poor';
    return 'bad';
}
