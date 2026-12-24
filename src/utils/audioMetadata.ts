/**
 * What a sample's row in the library says, and the pictures and lengths drawn
 * from it.
 */

// ============================================================================
// Types
// ============================================================================

export interface SampleMetadata {
  id: string;
  fileName: string;
  relativePath: string;
  libraryId: string;

  // Audio properties
  duration: number; // seconds
  sampleRate: number;
  channels: number;
  format: string; // 'wav', 'mp3', 'flac', etc.
  bitDepth?: number;
  bitrate?: number; // bits per second

  // Extracted metadata
  bpm?: number;
  key?: string; // 'C', 'Cm', 'C#', etc.

  // Waveform (stored separately, referenced here)
  hasWaveform: boolean;

  // Organization
  tags: string[];
  favorite: boolean;
  rating?: number; // 1-5

  // Timestamps
  addedAt: number;
  lastUsedAt?: number;

  // Source tracking
  fileSize: number;
  lastModified: number;
}

// ============================================================================
// Format Utilities
// ============================================================================

/**
 * Format a SAMPLE's length the way a clip card, a library row, a sampler slot
 * and a looper layer all say it: sub-second lengths keep one decimal, anything
 * longer rounds to whole seconds. Short, exact, and always in mono.
 *
 * This is the short voice; {@link formatDuration} is the long one (MM:SS /
 * HH:MM:SS) used where a running time is being read, not a length compared.
 * Four faceplates had their own copy of the two lines below and they had already
 * drifted apart in wording.
 */
export function formatSampleDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0s';
  if (seconds < 1) return `${seconds.toFixed(1)}s`;
  return `${Math.round(seconds)}s`;
}

/** A running time as a clock says it: `6:04`. */
export function formatClock(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 0;
  return `${Math.floor(safe / 60)}:${Math.floor(safe % 60).toString().padStart(2, '0')}`;
}

/**
 * The picture of a recorded sound on the core (the song's `peaks`: one byte
 * in two hex digits for each equal part of the sound, its loudest sample)
 * for the window a clip shows: from frame `start` for `frames` frames of a
 * sound `total` frames long, as `[min, max]` pairs for a waveform. Past the
 * end of the sound the window is silent.
 */
export function hexPeaksWindow(hex: string, total: number, start: number, frames: number): Float32Array {
  const parts = Math.floor(hex.length / 2);
  const levels = new Float32Array(parts);
  for (let i = 0; i < parts; i++) levels[i] = (parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0) / 255;
  const count = Math.max(1, Math.min(parts, Math.round(parts * (total > 0 ? frames / total : 1))));
  const out = new Float32Array(count * 2);
  if (!parts || total <= 0 || frames <= 0) return out;
  for (let i = 0; i < count; i++) {
    const from = start + (i / count) * frames;
    const to = start + ((i + 1) / count) * frames;
    let most = 0;
    for (let part = Math.max(0, Math.floor((from / total) * parts)); part < Math.min(parts, Math.ceil((to / total) * parts)); part++) most = Math.max(most, levels[part]!);
    out[i * 2] = -most;
    out[i * 2 + 1] = most;
  }
  return out;
}
