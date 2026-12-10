/**
 * The core kinds whose generic face carries a live panel above its dials:
 * a piano to play, a MIDI door, the voices sounding, a sample to drop, what
 * the engine hears, a recorder's takes, a looper's place, a plugin's host.
 * The dials and the driven list stay those of the generic face; the panel
 * adds what a kind's manifest cannot say. Sizes here so the projection lays
 * cards out without React.
 */

import type { Kind } from './protocol';

export interface LiveFace {
    /** Height the panel adds to the generic card. */
    extraHeight: number;
    /** Card width, when the panel needs more than the generic 200. */
    width?: number;
}

export const LIVE_FACES: Readonly<Record<string, LiveFace>> = {
    'keys.in': { extraHeight: 150, width: 300 },
    'midi.in': { extraHeight: 300, width: 300 },
    'audio.poly': { extraHeight: 40 },
    'audio.voice': { extraHeight: 80 },
    'audio.sampler': { extraHeight: 40 },
    'audio.soundfont': { extraHeight: 40 },
    'audio.string': { extraHeight: 40 },
    'audio.sample': { extraHeight: 104, width: 240 },
    'audio.in': { extraHeight: 48 },
    'audio.recorder': { extraHeight: 110, width: 220 },
    'audio.looper': { extraHeight: 150, width: 240 },
};

/** What every plugin kind (`clap.<id>`, `vst3.…`, `au.…`) adds to the generic card: its bar and footer (`CorePluginFace`). */
export const PLUGIN_FACE: LiveFace = { extraHeight: 64, width: 240 };

/** The live panel a kind's face carries, if any. */
export function liveFaceOf(kind: Kind | undefined, id: string | undefined): LiveFace | undefined {
    if (kind?.plugin) return PLUGIN_FACE;
    return id ? LIVE_FACES[id] : undefined;
}

/** The families of `audio.voice`, by the number its `family` input takes (`kinds/audio.voice/README.md`). */
export const VOICE_FAMILIES = ['Keys', 'Piano', 'E-piano', 'Organ', 'Mallet', 'Bell', 'Pluck', 'Bass', 'Strings', 'Brass', 'Reed', 'Flute', 'Lead', 'Pad', 'Percussion', 'World'] as const;

/** What the `state` output of `audio.looper` says, by its number (`kinds/audio.looper/README.md`). */
export const LOOPER_STATES = ['Empty', 'Waiting for the beat', 'Recording', 'Playing', 'Recording a layer', 'Stopped', 'Paused'] as const;

/** The `state` of an `audio.looper` that a `pause` holds. */
export const LOOPER_HELD = 6;

/** The most layers an `audio.looper` has, each with its `mute<n>` input. */
export const LOOPER_LAYERS = 8;

/** The input that mutes layer `n` (from 1) of an `audio.looper`. */
export const looperMute = (n: number) => `mute${n}`;
