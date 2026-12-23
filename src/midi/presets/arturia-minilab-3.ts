/**
 * Arturia MiniLab 3 Preset
 * 25-key MIDI controller with pads, knobs, faders, and touch strips
 */

import type { MIDIDevicePreset } from '../types';

export const arturiaMinilab3Preset: MIDIDevicePreset = {
  id: 'arturia-minilab-3',
  name: 'Arturia MiniLab 3',
  manufacturer: 'Arturia',
  matchPatterns: ['MiniLab 3', 'MiniLab3', 'Minilab 3', 'Minilab3'],

  // Only use the main MIDI port, ignore MCU/DIN/ALV ports
  preferredPort: 'MiniLab 3 MIDI',
  ignorePorts: ['MCU', 'DIN', 'ALV'],

  controls: {
    // 25 velocity-sensitive keys (no aftertouch on keys)
    keys: {
      noteRange: [48, 72], // C3 to C5 (2 octaves + 1)
      channel: 1,
      hasVelocity: true,
      hasAftertouch: false,
    },

    // 8 RGB velocity & pressure-sensitive pads (Bank A)
    // The 8 pads map the controller's Bank A (notes 36-43, channel 10). Bank B
    // sends a different note set (44-51) and is not mapped here.
    pads: [
      { id: 'pad-1', name: 'Pad 1', note: 36, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#FF5722' },
      { id: 'pad-2', name: 'Pad 2', note: 37, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#FF9800' },
      { id: 'pad-3', name: 'Pad 3', note: 38, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#FFC107' },
      { id: 'pad-4', name: 'Pad 4', note: 39, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#FFEB3B' },
      { id: 'pad-5', name: 'Pad 5', note: 40, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#8BC34A' },
      { id: 'pad-6', name: 'Pad 6', note: 41, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#4CAF50' },
      { id: 'pad-7', name: 'Pad 7', note: 42, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#00BCD4' },
      { id: 'pad-8', name: 'Pad 8', note: 43, channel: 10, hasVelocity: true, hasAftertouch: true, color: '#2196F3' },
    ],

    // 8 endless encoder knobs
    // Note: Exact CC numbers may vary based on user template
    // These are common defaults for filter/envelope parameters
    knobs: [
      { id: 'knob-1', name: 'Knob 1', cc: 74, channel: 1, mode: 'absolute', defaultValue: 64 }, // Cutoff
      { id: 'knob-2', name: 'Knob 2', cc: 71, channel: 1, mode: 'absolute', defaultValue: 64 }, // Resonance
      { id: 'knob-3', name: 'Knob 3', cc: 76, channel: 1, mode: 'absolute', defaultValue: 64 },
      { id: 'knob-4', name: 'Knob 4', cc: 77, channel: 1, mode: 'absolute', defaultValue: 64 },
      { id: 'knob-5', name: 'Knob 5', cc: 78, channel: 1, mode: 'absolute', defaultValue: 64 },
      { id: 'knob-6', name: 'Knob 6', cc: 79, channel: 1, mode: 'absolute', defaultValue: 64 },
      { id: 'knob-7', name: 'Knob 7', cc: 80, channel: 1, mode: 'absolute', defaultValue: 64 },
      { id: 'knob-8', name: 'Knob 8', cc: 81, channel: 1, mode: 'absolute', defaultValue: 64 },
    ],

    // 4 faders (confirmed CC numbers from research)
    faders: [
      { id: 'fader-1', name: 'Attack', cc: 82, channel: 1, defaultValue: 0 },
      { id: 'fader-2', name: 'Decay', cc: 83, channel: 1, defaultValue: 64 },
      { id: 'fader-3', name: 'Sustain', cc: 85, channel: 1, defaultValue: 127 },
      { id: 'fader-4', name: 'Release', cc: 17, channel: 1, defaultValue: 64 },
    ],

    // Pitch bend touch strip (left)
    pitchBend: {
      channel: 1,
    },

    // Modulation touch strip (right)
    modWheel: {
      cc: 1,
      channel: 1,
    },
  },
};
