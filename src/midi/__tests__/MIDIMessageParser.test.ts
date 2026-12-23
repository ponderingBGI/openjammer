/**
 * MIDI Message Parser Tests
 *
 * Tests parsing of MIDI messages, edge cases, and utility functions.
 */

import { describe, it, expect } from 'vitest';
import { parseMIDIMessage } from '../MIDIMessageParser';
import { MIDI_COMMANDS } from '../types';

describe('MIDIMessageParser', () => {
  describe('parseMIDIMessage', () => {
    const deviceId = 'test-device';
    const timestamp = 1000;

    describe('Note On messages', () => {
      it('should parse Note On message correctly', () => {
        // Note On, Channel 0, Note 60 (C4), Velocity 100
        const data = new Uint8Array([0x90, 60, 100]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event).not.toBeNull();
        expect(event?.type).toBe('noteOn');
        expect(event?.channel).toBe(0);
        if (event?.type === 'noteOn') {
          expect(event.note).toBe(60);
          expect(event.velocity).toBe(100);
          expect(event.normalizedVelocity).toBeCloseTo(100 / 127);
        }
      });

      it('should treat Note On with velocity 0 as Note Off', () => {
        const data = new Uint8Array([0x90, 60, 0]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event).not.toBeNull();
        expect(event?.type).toBe('noteOff');
      });

      it('should parse Note On on different channels', () => {
        // Channel 15 (0x9F)
        const data = new Uint8Array([0x9F, 60, 100]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event?.channel).toBe(15);
      });
    });

    describe('Note Off messages', () => {
      it('should parse Note Off message correctly', () => {
        // Note Off, Channel 0, Note 60, Velocity 64
        const data = new Uint8Array([0x80, 60, 64]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event).not.toBeNull();
        expect(event?.type).toBe('noteOff');
        if (event?.type === 'noteOff') {
          expect(event.note).toBe(60);
          expect(event.velocity).toBe(64);
        }
      });
    });

    describe('Control Change messages', () => {
      it('should parse CC message correctly', () => {
        // CC, Channel 0, Controller 1 (Mod Wheel), Value 127
        const data = new Uint8Array([0xB0, 1, 127]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event).not.toBeNull();
        expect(event?.type).toBe('cc');
        if (event?.type === 'cc') {
          expect(event.controller).toBe(1);
          expect(event.value).toBe(127);
          expect(event.normalizedValue).toBeCloseTo(1);
        }
      });

      it('should parse sustain pedal CC', () => {
        // CC 64 = Sustain pedal
        const data = new Uint8Array([0xB0, 64, 127]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event?.type).toBe('cc');
        if (event?.type === 'cc') {
          expect(event.controller).toBe(64);
        }
      });
    });

    describe('Pitch Bend messages', () => {
      it('should parse center pitch bend (no bend)', () => {
        // Pitch bend center = 8192 (0x2000)
        // LSB = 0, MSB = 64
        const data = new Uint8Array([0xE0, 0, 64]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event).not.toBeNull();
        expect(event?.type).toBe('pitchBend');
        if (event?.type === 'pitchBend') {
          expect(event.value).toBe(0); // Centered
          expect(event.normalizedValue).toBeCloseTo(0);
        }
      });

      it('should parse maximum pitch bend up', () => {
        // Max bend up = 16383 (0x3FFF)
        // LSB = 127, MSB = 127
        const data = new Uint8Array([0xE0, 127, 127]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        if (event?.type === 'pitchBend') {
          expect(event.value).toBe(8191); // Max positive
          expect(event.normalizedValue).toBeCloseTo(1, 1);
        }
      });

      it('should parse maximum pitch bend down', () => {
        // Min bend = 0 (0x0000)
        // LSB = 0, MSB = 0
        const data = new Uint8Array([0xE0, 0, 0]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        if (event?.type === 'pitchBend') {
          expect(event.value).toBe(-8192); // Max negative
          expect(event.normalizedValue).toBeCloseTo(-1);
        }
      });
    });

    describe('Aftertouch messages', () => {
      it('should parse channel aftertouch', () => {
        // Channel aftertouch, Channel 0, Pressure 100
        const data = new Uint8Array([0xD0, 100]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event).not.toBeNull();
        expect(event?.type).toBe('aftertouch');
        if (event?.type === 'aftertouch') {
          expect(event.pressure).toBe(100);
          expect(event.normalizedPressure).toBeCloseTo(100 / 127);
        }
      });

      it('should parse polyphonic aftertouch', () => {
        // Poly aftertouch, Channel 0, Note 60, Pressure 80
        const data = new Uint8Array([0xA0, 60, 80]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event?.type).toBe('aftertouch');
        if (event?.type === 'aftertouch') {
          expect(event.note).toBe(60);
          expect(event.pressure).toBe(80);
        }
      });
    });

    describe('Program Change messages', () => {
      it('should parse program change', () => {
        // Program change, Channel 0, Program 5
        const data = new Uint8Array([0xC0, 5]);
        const event = parseMIDIMessage(data, timestamp, deviceId);

        expect(event).not.toBeNull();
        expect(event?.type).toBe('programChange');
        if (event?.type === 'programChange') {
          expect(event.program).toBe(5);
        }
      });
    });

    describe('Edge cases', () => {
      it('should return null for empty data', () => {
        const event = parseMIDIMessage(new Uint8Array([]), timestamp, deviceId);
        expect(event).toBeNull();
      });

      it('should return null for truncated Note On (missing velocity)', () => {
        const data = new Uint8Array([0x90, 60]); // Missing velocity
        const event = parseMIDIMessage(data, timestamp, deviceId);
        expect(event).toBeNull();
      });

      it('should return null for system messages', () => {
        // System Exclusive
        const data = new Uint8Array([0xF0, 0x7E, 0x7F, 0x09, 0x01, 0xF7]);
        const event = parseMIDIMessage(data, timestamp, deviceId);
        expect(event).toBeNull();
      });

      it('should handle all 16 MIDI channels', () => {
        for (let channel = 0; channel < 16; channel++) {
          const statusByte = MIDI_COMMANDS.NOTE_ON | channel;
          const data = new Uint8Array([statusByte, 60, 100]);
          const event = parseMIDIMessage(data, timestamp, deviceId);
          expect(event?.channel).toBe(channel);
        }
      });
    });
  });
});
