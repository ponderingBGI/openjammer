/**
 * MIDI Module
 * Exports all MIDI-related functionality
 */

// Types
export * from './types';

// Manager
export { getMIDIManager, MIDIManager } from './MIDIManager';

// Presets
export { getPresetRegistry, MIDIPresetRegistry, type MIDIBundleConfig } from './MIDIDevicePresets';
export { genericPreset } from './presets/generic';
export { arturiaMinilab3Preset } from './presets/arturia-minilab-3';

// Voice Routing (U13) — control-side MIDI -> instrument note resolution
export {
  MIDIVoiceRouter,
  initMidiVoiceRouting,
  disposeMidiVoiceRouting,
  createDefaultRoutingContext,
  midiNoteToRowKey,
  isRowKeyInRange,
  DEFAULT_ROW_OCTAVES,
} from './routing';
export type {
  RoutingContext,
  GraphAccess,
  VoiceExecutor,
  MIDISource,
  ResolvedVoice,
  RowKey,
} from './routing';
