/**
 * MIDI Device Presets Registry
 * Manages device-specific preset configurations for known MIDI controllers
 */

import type { MIDIDevicePreset } from './types';
import { genericPreset } from './presets/generic';
import { arturiaMinilab3Preset } from './presets/arturia-minilab-3';

class MIDIPresetRegistry {
  private static instance: MIDIPresetRegistry | null = null;
  private presets: Map<string, MIDIDevicePreset> = new Map();

  private constructor() {
    // Register built-in presets
    this.registerPreset(genericPreset);
    this.registerPreset(arturiaMinilab3Preset);
  }

  /**
   * Get the singleton instance
   */
  static getInstance(): MIDIPresetRegistry {
    if (!MIDIPresetRegistry.instance) {
      MIDIPresetRegistry.instance = new MIDIPresetRegistry();
    }
    return MIDIPresetRegistry.instance;
  }

  /**
   * Register a preset
   */
  registerPreset(preset: MIDIDevicePreset): void {
    this.presets.set(preset.id, preset);
  }

  /**
   * Get a preset by ID
   */
  getPreset(id: string): MIDIDevicePreset | null {
    return this.presets.get(id) ?? null;
  }

  /**
   * Get all registered presets
   */
  getAllPresets(): MIDIDevicePreset[] {
    return Array.from(this.presets.values());
  }

  /**
   * Try to match a device name to a preset
   * Returns null if no match found (use generic)
   */
  matchDevice(deviceName: string): MIDIDevicePreset | null {
    const normalizedName = deviceName.toLowerCase();

    for (const preset of this.presets.values()) {
      if (preset.id === 'generic') continue;

      for (const pattern of preset.matchPatterns) {
        if (normalizedName.includes(pattern.toLowerCase())) {
          return preset;
        }
      }
    }

    return null;
  }
}

/**
 * Get the preset registry singleton
 */
export function getPresetRegistry(): MIDIPresetRegistry {
  return MIDIPresetRegistry.getInstance();
}
