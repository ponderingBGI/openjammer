/**
 * Audio Clip Utilities
 *
 * Helper functions for creating, loading, and manipulating audio clips.
 * These enable the drag-and-drop flow between the library and the canvas.
 */

import type { AudioClip } from '../engine/types';
import type { LibraryItem } from '../store/libraryStore';

// Re-export async waveform generation for non-blocking execution
export { generateWaveformPeaksAsync } from '../workers/waveformWorkerClient';

// ============================================================================
// Clip Creation
// ============================================================================

/**
 * Create an AudioClip from a library sample
 *
 * This is used when dragging a sample from the library onto the canvas.
 */
export function createClipFromSample(
    sample: LibraryItem,
    waveformData: number[] | Float32Array,
    sourceNodeId?: string
): AudioClip {
    const now = Date.now();

    // Convert Float32Array to number[] if needed
    const peaks = waveformData instanceof Float32Array
        ? Array.from(waveformData)
        : waveformData;

    return {
        id: `clip-${now}-${Math.random().toString(36).substr(2, 9)}`,
        sampleId: sample.id,
        sampleName: sample.fileName,
        startFrame: 0,
        endFrame: -1,
        durationSeconds: sample.duration,
        sampleRate: sample.sampleRate,
        waveformPeaks: downsampleWaveform(peaks, 64),
        position: null,
        width: 120,
        height: 40,
        sourceType: 'library',
        sourceNodeId,
        createdAt: now,
        lastModifiedAt: now,
    };
}

// ============================================================================
// Waveform Processing
// ============================================================================

/**
 * Downsample waveform data to a target number of points
 *
 * Takes the maximum absolute value in each segment for peak display.
 */
export function downsampleWaveform(data: number[], targetPoints: number): number[] {
    if (data.length <= targetPoints) {
        // Pad with zeros if needed
        const padded = [...data];
        while (padded.length < targetPoints) {
            padded.push(0);
        }
        return padded;
    }

    const result: number[] = [];
    const segmentSize = data.length / targetPoints;

    for (let i = 0; i < targetPoints; i++) {
        const start = Math.floor(i * segmentSize);
        const end = Math.floor((i + 1) * segmentSize);

        let maxAbs = 0;
        for (let j = start; j < end && j < data.length; j++) {
            const abs = Math.abs(data[j]);
            if (abs > maxAbs) maxAbs = abs;
        }
        result.push(maxAbs);
    }

    return result;
}
