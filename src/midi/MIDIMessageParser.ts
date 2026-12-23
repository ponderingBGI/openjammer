/**
 * MIDI Message Parser
 * Converts raw MIDI bytes to typed event objects
 */

import type {
  MIDIEvent,
  MIDINoteEvent,
  MIDICCEvent,
  MIDIPitchBendEvent,
  MIDIAftertouchEvent,
  MIDIProgramChangeEvent,
} from './types';
import { MIDI_COMMANDS } from './types';

/**
 * Parse raw MIDI message bytes into a typed event
 */
export function parseMIDIMessage(
  data: Uint8Array,
  timestamp: number,
  deviceId: string
): MIDIEvent | null {
  if (data.length === 0) return null;

  const statusByte = data[0];
  const command = statusByte & 0xf0; // Upper nibble
  const channel = statusByte & 0x0f; // Lower nibble

  switch (command) {
    case MIDI_COMMANDS.NOTE_OFF:
      return parseNoteOff(data, channel, timestamp, deviceId);

    case MIDI_COMMANDS.NOTE_ON:
      return parseNoteOn(data, channel, timestamp, deviceId);

    case MIDI_COMMANDS.POLY_AFTERTOUCH:
      return parsePolyAftertouch(data, channel, timestamp, deviceId);

    case MIDI_COMMANDS.CONTROL_CHANGE:
      return parseControlChange(data, channel, timestamp, deviceId);

    case MIDI_COMMANDS.PROGRAM_CHANGE:
      return parseProgramChange(data, channel, timestamp, deviceId);

    case MIDI_COMMANDS.CHANNEL_AFTERTOUCH:
      return parseChannelAftertouch(data, channel, timestamp, deviceId);

    case MIDI_COMMANDS.PITCH_BEND:
      return parsePitchBend(data, channel, timestamp, deviceId);

    default:
      // System / unsupported messages are not note or controller data: ignore.
      return null;
  }
}

/**
 * Parse Note Off message
 */
function parseNoteOff(
  data: Uint8Array,
  channel: number,
  timestamp: number,
  deviceId: string
): MIDINoteEvent | null {
  if (data.length < 3) return null;

  return {
    type: 'noteOff',
    note: data[1],
    velocity: data[2],
    normalizedVelocity: data[2] / 127,
    channel,
    timestamp,
    deviceId,
  };
}

/**
 * Parse Note On message
 * Note: velocity 0 is treated as Note Off
 */
function parseNoteOn(
  data: Uint8Array,
  channel: number,
  timestamp: number,
  deviceId: string
): MIDINoteEvent | null {
  if (data.length < 3) return null;

  const velocity = data[2];
  const isNoteOff = velocity === 0;

  return {
    type: isNoteOff ? 'noteOff' : 'noteOn',
    note: data[1],
    velocity,
    normalizedVelocity: velocity / 127,
    channel,
    timestamp,
    deviceId,
  };
}

/**
 * Parse Polyphonic Aftertouch message
 */
function parsePolyAftertouch(
  data: Uint8Array,
  channel: number,
  timestamp: number,
  deviceId: string
): MIDIAftertouchEvent | null {
  if (data.length < 3) return null;

  return {
    type: 'aftertouch',
    note: data[1],
    pressure: data[2],
    normalizedPressure: data[2] / 127,
    channel,
    timestamp,
    deviceId,
  };
}

/**
 * Parse Control Change message
 */
function parseControlChange(
  data: Uint8Array,
  channel: number,
  timestamp: number,
  deviceId: string
): MIDICCEvent | null {
  if (data.length < 3) return null;

  return {
    type: 'cc',
    controller: data[1],
    value: data[2],
    normalizedValue: data[2] / 127,
    channel,
    timestamp,
    deviceId,
  };
}

/**
 * Parse Program Change message
 */
function parseProgramChange(
  data: Uint8Array,
  channel: number,
  timestamp: number,
  deviceId: string
): MIDIProgramChangeEvent | null {
  if (data.length < 2) return null;

  return {
    type: 'programChange',
    program: data[1],
    channel,
    timestamp,
    deviceId,
  };
}

/**
 * Parse Channel Aftertouch message
 */
function parseChannelAftertouch(
  data: Uint8Array,
  channel: number,
  timestamp: number,
  deviceId: string
): MIDIAftertouchEvent | null {
  if (data.length < 2) return null;

  return {
    type: 'aftertouch',
    pressure: data[1],
    normalizedPressure: data[1] / 127,
    channel,
    timestamp,
    deviceId,
  };
}

/**
 * Parse Pitch Bend message
 * Pitch bend uses 14-bit resolution: LSB (data1) + MSB (data2)
 * Range: 0-16383, with 8192 being center (no bend)
 */
function parsePitchBend(
  data: Uint8Array,
  channel: number,
  timestamp: number,
  deviceId: string
): MIDIPitchBendEvent | null {
  if (data.length < 3) return null;

  const lsb = data[1];
  const msb = data[2];
  const value = (msb << 7) | lsb; // 0-16383
  const centered = value - 8192; // -8192 to +8191

  return {
    type: 'pitchBend',
    value: centered,
    normalizedValue: centered / 8192, // -1 to +1
    channel,
    timestamp,
    deviceId,
  };
}
