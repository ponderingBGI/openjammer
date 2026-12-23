/**
 * Audio Store - audio settings the page keeps, keyboard mapping, and mode switching.
 *
 * It drives no engine: the keys are played by `core/coreKeys.ts` and the
 * settings reach the engine through `core/coreAudioSettings.ts`.
 */

import { create } from 'zustand';
import type { LatencyClassification } from '../core/latency';

// Re-exported for back-compat: the classification type lives in `core/latency`.
export type { LatencyClassification };

// ============================================================================
// Audio Configuration Types
// ============================================================================

export interface AudioConfig {
    sampleRate: number; // User-requested or auto-detected engine/device rate in Hz.
    latencyHint: AudioContextLatencyCategory | number;
    lowLatencyMode: boolean; // Disables echo cancellation, noise suppression, AGC
    /** Engine click level (0..1). */
    clickGain?: number;
}

export interface AudioMetrics {
    source: 'native' | 'browser'; // Which backend produced this snapshot
    running: boolean;             // Whether that backend is actually making sound
    baseLatency: number;          // Browser processing (ms); 0 on native
    outputLatency: number;        // Output device / cpal buffering floor (ms)
    totalLatency: number;         // baseLatency + outputLatency (ms)
    estimatedRoundTrip: number;   // Total perceived latency for live playing (ms)
    classification: LatencyClassification;
    isBluetoothSuspected: boolean; // True if outputLatency > 100ms (browser only)
    bufferFrames: number | null;  // Native fixed buffer; null = device period / browser
    sampleRate: number;           // Current sample rate (Hz)
    lastUpdated: number;          // Timestamp
}

export interface DeviceInfo {
    isUSBAudioInterface: boolean;
    deviceLabel: string;
    sampleRate: number | null; // Last detected engine/device rate, if known.
}

// ============================================================================
// Store Interface
// ============================================================================

interface AudioStore {
    // Audio Context State
    isAudioContextReady: boolean;
    setAudioContextReady: (ready: boolean) => void;

    // Audio Configuration
    audioConfig: AudioConfig;
    setAudioConfig: (config: Partial<AudioConfig>) => void;

    // True once the player has explicitly chosen a low-latency state this session.
    // Gates the USB auto-enable (useUsbLowLatencyDefault) so we never override an
    // explicit choice. Deliberately NOT persisted — each launch re-evaluates the
    // USB default, but an explicit toggle wins for the rest of the session.
    lowLatencyUserSet: boolean;
    setLowLatencyUserSet: (userSet: boolean) => void;

    // Audio Metrics
    audioMetrics: AudioMetrics;
    updateAudioMetrics: (metrics: Partial<AudioMetrics>) => void;

    // Device Detection
    deviceInfo: DeviceInfo;
    setDeviceInfo: (info: Partial<DeviceInfo>) => void;

    // Selected devices
    selectedInputDevice: string | null;
    selectedOutputDevice: string | null;
    setSelectedInputDevice: (deviceId: string | null) => void;
    setSelectedOutputDevice: (deviceId: string | null) => void;

    // Keyboard Velocity (0-1 normalized for computer keyboard)
    defaultVelocity: number; // 0-1, default 0.8
    setDefaultVelocity: (velocity: number) => void;

    // Mode Switching (key 1 = config mode, 2-9 = keyboard nodes)
    currentMode: number; // 1 = config, 2-9 = keyboard node modes
    setCurrentMode: (mode: number) => void;

    // Tracks if current mode has no keyboard assigned (for warning display)
    isModeUnassigned: boolean;
}

export const useAudioStore = create<AudioStore>((set) => ({
    // Audio Context State
    isAudioContextReady: false,
    setAudioContextReady: (ready) => set({ isAudioContextReady: ready }),

    // Audio Configuration
    audioConfig: {
        sampleRate: 48000,
        latencyHint: 'interactive',
        lowLatencyMode: false,
        clickGain: 0.2,
    },
    setAudioConfig: (config) => set((state) => ({
        audioConfig: { ...state.audioConfig, ...config }
    })),

    lowLatencyUserSet: false,
    setLowLatencyUserSet: (userSet) => set({ lowLatencyUserSet: userSet }),

    // Audio Metrics
    audioMetrics: {
        source: 'browser' as const,
        running: false,
        baseLatency: 0,
        outputLatency: 0,
        totalLatency: 0,
        estimatedRoundTrip: 0,
        classification: 'good' as LatencyClassification,
        isBluetoothSuspected: false,
        bufferFrames: null,
        sampleRate: 48000,
        lastUpdated: 0
    },
    updateAudioMetrics: (metrics) => set((state) => ({
        audioMetrics: { ...state.audioMetrics, ...metrics }
    })),

    // Device Info
    deviceInfo: {
        isUSBAudioInterface: false,
        deviceLabel: '',
        sampleRate: null
    },
    setDeviceInfo: (info) => set((state) => ({
        deviceInfo: { ...state.deviceInfo, ...info }
    })),

    // Selected Devices
    selectedInputDevice: null,
    selectedOutputDevice: null,
    setSelectedInputDevice: (deviceId) => set({ selectedInputDevice: deviceId }),
    setSelectedOutputDevice: (deviceId) => set({ selectedOutputDevice: deviceId }),

    // Keyboard Velocity
    defaultVelocity: 0.8,
    setDefaultVelocity: (velocity) => set({ defaultVelocity: Math.max(0, Math.min(1, velocity)) }),

    // Mode Switching
    currentMode: 1, // Start in config mode
    // Whether a node holds the number is the core's to say (`coreKeys.settleUnassigned`).
    setCurrentMode: (mode) => set({ currentMode: mode, isModeUnassigned: mode >= 2 && mode <= 9 }),
    isModeUnassigned: false,
}));
