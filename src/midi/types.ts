/**
 * MIDI Type Definitions
 * MIDI devices and the presets of known controllers
 */

// ============================================================================
// Device Information
// ============================================================================

export interface MIDIDeviceInfo {
  id: string;
  name: string;
  manufacturer: string;
  state: 'connected' | 'disconnected';
  type: 'input' | 'output';
  version?: string;
  /** On the core: the number a `midi.in`'s `device` takes for it. */
  number?: number;
}

// ============================================================================
// Device Presets
// ============================================================================

export interface MIDIKeyboardLayout {
  noteRange: [number, number]; // [startNote, endNote]
  range?: [number, number];    // Alias for noteRange (for compatibility)
  channel: number;
  hasVelocity: boolean;
  hasAftertouch: boolean;
}

export interface MIDIPadLayout {
  id: string;
  name: string;
  note: number;
  channel: number;
  hasVelocity: boolean;
  hasAftertouch: boolean;
  color?: string; // RGB hex for visualization
}

export interface MIDIKnobLayout {
  id: string;
  name: string;
  cc: number;
  channel: number;
  mode: 'absolute' | 'relative';
  defaultValue?: number;
}

export interface MIDIFaderLayout {
  id: string;
  name: string;
  cc: number;
  channel: number;
  defaultValue?: number;
}

export interface MIDIDevicePreset {
  id: string;                 // Unique preset ID (e.g., "arturia-minilab-3")
  name: string;               // Display name
  manufacturer: string;       // Manufacturer name
  matchPatterns: string[];    // USB device name patterns for auto-detection

  controls: {
    keys?: MIDIKeyboardLayout;
    pads?: MIDIPadLayout[];
    knobs?: MIDIKnobLayout[];
    faders?: MIDIFaderLayout[];
    pitchBend?: { channel: number };
    modWheel?: { cc: number; channel: number };
  };

  // Port configuration for known multi-port devices
  preferredPort?: string;     // Port name pattern to use (e.g., "MiniLab 3 MIDI")
}
