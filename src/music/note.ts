// src/music/note.ts — shared pitch math (SSOT). MIDI-integer first: the agent and
// the human's future music nodes call THESE helpers so neither hand-rolls pitch
// arithmetic (the wrong-note failure mode an AudioReport cannot catch). Pure.

const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;

/** MIDI note -> a display name like "A4" (C-1 = 0, A4 = 69; sharp spelling). */
export function midiToNote(midi: number): string {
    const m = Math.round(midi);
    const name = SHARP_NAMES[((m % 12) + 12) % 12];
    const octave = Math.floor(m / 12) - 1;
    return `${name}${octave}`;
}

/** Clamp + round to the valid MIDI pitch range [0, 127]. */
export function clampMidi(midi: number): number {
    return Math.max(0, Math.min(127, Math.round(midi)));
}
