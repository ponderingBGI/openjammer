// src/music/note.ts — shared pitch math (SSOT). MIDI-integer first: the agent and
// the human's future music nodes call THESE helpers so neither hand-rolls pitch
// arithmetic (the wrong-note failure mode an AudioReport cannot catch). Pure.

/** Clamp + round to the valid MIDI pitch range [0, 127]. */
export function clampMidi(midi: number): number {
    return Math.max(0, Math.min(127, Math.round(midi)));
}
