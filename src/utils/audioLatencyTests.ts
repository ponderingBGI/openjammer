/**
 * Low-latency guide helpers.
 *
 * What the low-latency guide asks: the system it is on, whether a device's name
 * is an audio interface's, and how a delay is rated and written.
 */

// ============================================
// Types
// ============================================

export type Platform = 'windows' | 'mac' | 'linux' | 'unknown';

export interface AudioDeviceInfo {
  deviceId: string;
  label: string;
  kind: 'audioinput' | 'audiooutput';
  isDefault: boolean;
  isExternal: boolean;
  manufacturer?: string;
}

export interface LatencyInfo {
  baseLatency: number;
  outputLatency: number;
  totalLatency: number;
  sampleRate: number;
}

export interface AudioTestResult {
  success: boolean;
  message: string;
  data?: unknown;
}

// ============================================
// Platform Detection
// ============================================

/**
 * Detect the user's operating system
 */
export function detectPlatform(): Platform {
  const userAgent = navigator.userAgent.toLowerCase();
  const platform = navigator.platform?.toLowerCase() || '';

  if (platform.includes('win') || userAgent.includes('windows')) {
    return 'windows';
  }

  if (
    platform.includes('mac') ||
    userAgent.includes('macintosh') ||
    userAgent.includes('mac os')
  ) {
    return 'mac';
  }

  if (platform.includes('linux') || userAgent.includes('linux')) {
    return 'linux';
  }

  return 'unknown';
}

// ============================================
// Audio Device Detection
// ============================================

/**
 * Check if a device appears to be an external audio interface
 */
export function isExternalDevice(label: string): boolean {
  if (!label) return false;

  const lowerLabel = label.toLowerCase();

  // Common USB audio interface brands
  const externalIndicators = [
    'focusrite',
    'scarlett',
    'usb',
    'external',
    'interface',
    'motu',
    'presonus',
    'steinberg',
    'universal audio',
    'ua',
    'apollo',
    'audient',
    'ssl',
    'rme',
    'behringer',
    'tascam',
    'zoom',
    'native instruments',
    'komplete audio',
    'm-audio',
    'arturia',
    'minifuse',
    'audiofuse',
    'clarett',
    '2i2',
    '4i4',
    '18i8',
    '18i20',
    'solo',
  ];

  // Exclude built-in devices
  const builtInIndicators = [
    'built-in',
    'internal',
    'speakers',
    'headphone',
    'macbook',
    'realtek',
    'conexant',
    'intel',
    'cirrus',
  ];

  // Check for built-in indicators first
  if (builtInIndicators.some((indicator) => lowerLabel.includes(indicator))) {
    return false;
  }

  // Check for external indicators
  return externalIndicators.some((indicator) => lowerLabel.includes(indicator));
}

// ============================================
// Latency Measurement
// ============================================

/**
 * Get latency quality rating
 */
export function getLatencyRating(
  totalLatencyMs: number
): 'good' | 'okay' | 'bad' {
  if (totalLatencyMs < 10) return 'good';
  if (totalLatencyMs < 20) return 'okay';
  return 'bad';
}

/**
 * Format latency for display
 */
export function formatLatency(ms: number): string {
  if (ms === 0) return '0 ms';
  if (ms < 1) return `${(ms * 1000).toFixed(1)} µs`;
  return `${ms.toFixed(1)} ms`;
}
