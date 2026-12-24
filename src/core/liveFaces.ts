/**
 * The core kinds whose generic face carries a live panel above its dials:
 * a piano to play, a MIDI door, the voices sounding, a sample to drop, what
 * the engine hears, a recorder's takes, a looper's place, a plugin's host.
 * The dials and the driven list stay those of the generic face; the panel
 * adds what a kind's manifest cannot say. Sizes here so the projection lays
 * cards out without React.
 */

import { fromCards, portsFromCards } from './cards';
import { PICTURE_HEIGHT } from './cards/card';
import type { Kind } from './protocol';
import { DRUM_KITS, RECORDED } from './recorded';

interface LiveFace {
    /** Height the panel adds to the generic card. */
    extraHeight: number;
    /** Card width, when the panel needs more than the generic 200. */
    width?: number;
}

/** One thing for every instrument that ships, and another for those whose card is hit. */
const forRecorded = <T>(value: T, kits = value): Record<string, T> => Object.fromEntries(RECORDED.map(({ kind }) => [kind, DRUM_KITS.has(kind) ? kits : value]));

export { PICTURE_HEIGHT };

export const LIVE_FACES: Readonly<Record<string, LiveFace>> = {
    ...fromCards((card) => card.panel),
    'keys.in': { extraHeight: 150, width: 300 },
    'midi.in': { extraHeight: 300, width: 300 },
    'audio.sampler': { extraHeight: 560, width: 280 },
    ...forRecorded({ extraHeight: PICTURE_HEIGHT, width: 258 }, { extraHeight: 188, width: 298 }),
    'audio.organ': { extraHeight: 130, width: 258 },
    'instrument.organ': { extraHeight: 130, width: 258 },
    'note.steps': { extraHeight: 190, width: 302 },
    'ctl.morph': { extraHeight: 130, width: 302 },
    'audio.looper': { extraHeight: 216, width: 304 },
    'audio.gain': { extraHeight: 116, width: 258 },
    'audio.filter': { extraHeight: 160, width: 258 },
    'audio.compressor': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.duck': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.master': { extraHeight: PICTURE_HEIGHT, width: 258 },
};

/** The kinds that are played on their own card, with no keyboard: a drum kit is hit. */
export const PLAYED_BY_HAND: ReadonlySet<string> = new Set(['audio.drums', ...DRUM_KITS]);

/** What every plugin kind (`clap.<id>`, `vst3.…`, `au.…`) adds to the generic card: its bar and footer (`CorePluginFace`). */
const PLUGIN_FACE: LiveFace = { extraHeight: 64, width: 240 };

/** The live panel a kind's face carries, if any. */
export function liveFaceOf(kind: Kind | undefined, id: string | undefined): LiveFace | undefined {
    if (kind?.plugin) return PLUGIN_FACE;
    return id ? LIVE_FACES[id] : undefined;
}

/**
 * Inputs that are sockets and no control: what follows the song with no wire,
 * and what of a transport is for a cable or for who writes the patch. The
 * transport at the edge of the canvas plays it, moves it and sets its loop.
 */
const SOCKETS_ONLY: Readonly<Record<string, ReadonlySet<string>>> = {
    ...portsFromCards((card) => card.socketOnly),
};

/** Whether an input has a socket on its card and no control. */
export const isSocketOnly = (kind: string, port: string): boolean => SOCKETS_ONLY[kind]?.has(port) ?? false;

/** The families of `audio.voice`, by the number its `family` input takes (`kinds/audio.voice/README.md`). */
export const VOICE_FAMILIES = ['Synth keys', 'Piano', 'Electric piano', 'Organ', 'Mallet', 'Bell', 'Pluck', 'Bass', 'Strings', 'Brass', 'Reed', 'Flute', 'Lead', 'Pad', 'Percussion', 'World'] as const;

/** The family an `audio.voice` plays for a `family` value, as the kind reads it: rounded, wrapped round the sixteen. */
export function voiceFamilyOf(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.trunc(value + 0.5)) % VOICE_FAMILIES.length : 0;
}

/** What the `state` output of `audio.looper` says, by its number (`kinds/audio.looper/README.md`). */
export const LOOPER_STATES = ['Empty', 'Waiting for the beat', 'Recording', 'Playing', 'Recording a layer', 'Stopped', 'Paused'] as const;

/** The `state` of an `audio.looper` that a `pause` holds. */
export const LOOPER_HELD = 6;

/** The most layers an `audio.looper` has, each with its `mute<n>` input. */
export const LOOPER_LAYERS = 8;

/** The input that mutes layer `n` (from 1) of an `audio.looper`. */
export const looperMute = (n: number) => `mute${n}`;

/** The input that holds the sound of layer `n` (from 1) of an `audio.looper`, as a stored file. */
export const looperLayer = (n: number) => `layer${n}`;

/** The input that holds the key of step `n` (from 1) of a `note.steps`. */
export const stepInput = (n: number) => `s${n}`;
const STEP_INPUTS = Array.from({ length: 8 }, (_, i) => stepInput(i + 1));
/** What a `note.steps` keeps time by: it follows the song with no wire, so there is no dial. */
export const STEPS_CLOCK = ['playing', 'position', 'bpm'] as const;

/** What a fader between two moods keeps of each dial it turns (`kinds/ctl.morph/kind.oj`), and what it gives it: lines on its card. */
export const MORPH_PLACES = 16;
export const MORPH_INPUTS = ['log', ...Array.from({ length: MORPH_PLACES }, (_, i) => [`a${i + 1}`, `b${i + 1}`]).flat()];
export const MORPH_OUTPUTS = Array.from({ length: MORPH_PLACES }, (_, i) => `v${i + 1}`);

/** The inputs of a sampler's eight zones: each a sample and its root. */
const SAMPLER_PORTS = Array.from({ length: 8 }, (_, i) => [`zone${i + 1}`, `root${i + 1}`]).flat();

/** What the face of an organ has: its nine drawbars, from the longest pipe to the shortest, and the speed of its speaker (`Nodes/drawn/Drawbars.tsx`). */
export const DRAWBARS = ['d16', 'd513', 'd8', 'd4', 'd223', 'd2', 'd135', 'd113', 'd1'] as const;
const ORGAN = [...DRAWBARS, 'rotor'];

/** The inputs a live panel draws a control for, each with its socket. */
export const PANEL_DIALS: Readonly<Record<string, readonly string[]>> = {
    ...fromCards((card) => card.panelDials),
    'audio.sampler': ['level', 'attack', 'decay', 'sustain', 'release'],
    'audio.organ': ORGAN,
    'instrument.organ': ORGAN,
    'note.steps': STEP_INPUTS,
    'ctl.morph': ['at'],
    'audio.looper': ['length'],
};

/**
 * Inputs a live panel above the generic face draws itself, by kind, so the
 * face below gives them no dial, well or button of their own: a voice's
 * family by name, a sampler's zones, roots, gain and
 * envelope as the old Sampler card drew them, a recorder's start and stop
 * and its gate by its Record button, a microphone's mute by its button, a looper's pedals, mutes, layers and length by its tape, a
 * player's song, places, beats and loop by its wave, a sample's crop by the handles on its waveform, a device's map by the cables
 * from its controls and its `does` by holding what a pad is to press, a sequencer's steps by their columns, an organ's drawbars
 * and the speed of its speaker by its picture. What a hand on a
 * keyboard does to a recorded instrument, and its transposing, are for a cable.
 */
const PANEL_INPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
    ...portsFromCards((card) => card.panelInputs),
    'midi.in': new Set(['device', 'cc', 'map', 'does']),
    ...forRecorded(new Set(['pedal', 'bend', 'transpose'])),
    'audio.organ': new Set(['pedal', 'bend', 'transpose', ...ORGAN]),
    'instrument.organ': new Set(['pedal', 'bend', 'transpose', ...ORGAN]),
    'audio.sampler': new Set([...SAMPLER_PORTS, ...PANEL_DIALS['audio.sampler']!]),
    'audio.looper': new Set(['press', 'record', 'play', 'stop', 'pause', 'clear', 'undo', 'drop', 'back', 'length', 'playing', 'position', 'bpm', 'waits', 'resume', ...Array.from({ length: LOOPER_LAYERS }, (_, i) => [looperMute(i + 1), looperLayer(i + 1)]).flat()]),
    'note.steps': new Set([...STEP_INPUTS, ...STEPS_CLOCK]),
    'ctl.morph': new Set(['at', ...MORPH_INPUTS]),
};

/** Whether a kind's live panel draws an input itself. */
export function panelDraws(kind: string, port: string): boolean {
    return PANEL_INPUTS[kind]?.has(port) ?? false;
}

/**
 * Outputs a live panel already shows, by kind, so the readouts under the
 * face do not say them again: a recorder's take, its recording and its
 * length (the takes list, the Record button and the clock), the peak the
 * engine hears (the Microphone's meter and dB; its rms is read out still),
 * what the hands on a keyboard already know (its wheels and pedal).
 * Their sockets stay, to be wired.
 */
const PANEL_OUTPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
    ...portsFromCards((card) => card.panelOutputs),
    'audio.looper': new Set(['state', 'layers', 'kept', 'old', 'position', 'loop', 'level', 'resume']),
    'keys.in': new Set(['bend', 'wheel', 'sustain', 'control']),
    'midi.in': new Set(['bend', 'wheel', 'sustain', 'control']),
    'note.steps': new Set(['at']),
    'ctl.morph': new Set(['now', ...MORPH_OUTPUTS]),
};

/** Whether a kind's live panel shows an output itself. */
export function panelShows(kind: string, port: string): boolean {
    return PANEL_OUTPUTS[kind]?.has(port) ?? false;
}

/**
 * Inputs a kind's card keeps folded until it is opened: the ones a player
 * seldom turns, or that a wire usually sets, so the card is the instrument and
 * not its every setting. An instrument keeps three dials at most. One with a
 * cable of its own is out, so the cable is seen to end at what it turns.
 */
const FOLDED_INPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
    ...portsFromCards((card) => card.folded),
    'keys.in': new Set(['channel', 'cc']),
    'midi.in': new Set(['channel', 'name']),
    'audio.gain': new Set(['glide']),
    'audio.master': new Set(['compare']),
    'audio.filter': new Set(['mode']),
    'audio.looper': new Set(['wet', 'dry']),
    'note.steps': new Set(['step', 'velocity', 'beats', 'swing']),
    'ctl.morph': new Set(['glide']),
    'audio.organ': new Set(['tone', 'click', 'percussion', 'vibrato', 'drive', 'rotary', 'level']),
    ...forRecorded(new Set(['touch', 'tone', 'attack', 'release', 'percussion', 'vibrato', 'drive', 'room', 'level']), new Set(['touch', 'tone', 'attack', 'release', 'kit', 'tune', 'decay', 'snap', 'drive', 'room', 'level'])),
    'audio.sampler': new Set(['loop', 'loop_start', 'loop_end', 'pedal', 'bend', 'range', 'transpose']),
};

/**
 * Inputs that a card's picture shows (`Nodes/drawn`), turned by its beads. Their
 * dials are in the fold, for the exact number. Those of a recorded instrument are
 * there alone: its picture is played. A device's knobs take all of them first
 * (`deviceEdits.ts`).
 */
const PICTURED_INPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
    ...portsFromCards((card) => card.pictured),
    ...forRecorded(new Set(['attack', 'release', 'level']), new Set()),
    'audio.organ': new Set(ORGAN),
    'instrument.organ': new Set(ORGAN),
    'audio.gain': new Set(['gain']),
    'audio.filter': new Set(['cutoff', 'resonance']),
    'note.steps': new Set(['length']),
    'audio.compressor': new Set(['threshold', 'ratio', 'attack', 'release']),
    'audio.duck': new Set(['depth', 'release', 'level']),
    'audio.master': new Set(['gain', 'ceiling']),
    'picture.shape': new Set(['x', 'y', 'turn', 'soft', 'width', 'height', 'back']),
};

/** Whether an input is seen in a kind's picture. */
export function pictured(kind: string, port: string): boolean {
    return PICTURED_INPUTS[kind]?.has(port) ?? false;
}

/** Whether a kind's face keeps an input until its card is opened. */
export function folded(kind: string, port: string): boolean {
    return pictured(kind, port) || (FOLDED_INPUTS[kind]?.has(port) ?? false);
}
