/**
 * The core kinds whose generic face carries a live panel above its dials:
 * a piano to play, a MIDI door, the voices sounding, a sample to drop, what
 * the engine hears, a recorder's takes, a looper's place, a plugin's host.
 * The dials and the driven list stay those of the generic face; the panel
 * adds what a kind's manifest cannot say. Sizes here so the projection lays
 * cards out without React.
 */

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

/** What a picture of a sound (`Nodes/drawn`) adds to the height of its card. */
export const PICTURE_HEIGHT = 116;

export const LIVE_FACES: Readonly<Record<string, LiveFace>> = {
    'keys.in': { extraHeight: 150, width: 300 },
    'midi.in': { extraHeight: 300, width: 300 },
    'audio.poly': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.voice': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.synth': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.sampler': { extraHeight: 560, width: 280 },
    'audio.soundfont': { extraHeight: 80 },
    'audio.string': { extraHeight: PICTURE_HEIGHT, width: 258 },
    ...forRecorded({ extraHeight: PICTURE_HEIGHT, width: 258 }, { extraHeight: 188, width: 298 }),
    'audio.organ': { extraHeight: 130, width: 258 },
    'instrument.organ': { extraHeight: 130, width: 258 },
    'audio.drums': { extraHeight: 188, width: 298 },
    'note.steps': { extraHeight: 190, width: 302 },
    'ctl.morph': { extraHeight: 130, width: 302 },
    'audio.sample': { extraHeight: 104, width: 240 },
    'audio.slicer': { extraHeight: 104, width: 240 },
    'audio.in': { extraHeight: 84, width: 258 },
    'audio.tuner': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.recorder': { extraHeight: 190, width: 220 },
    'audio.looper': { extraHeight: 216, width: 304 },
    'audio.player': { extraHeight: 216, width: 384 },
    'audio.decks': { extraHeight: 190, width: 384 },
    'picture.out': { extraHeight: 130, width: 224 },
    'video.in': { extraHeight: 190, width: 256 },
    'video.out': { extraHeight: 150, width: 256 },
    'text.lyrics': { extraHeight: 190, width: 300 },
    'audio.gain': { extraHeight: 116, width: 258 },
    'audio.isolator': { extraHeight: 116, width: 258 },
    'audio.tune': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.filter': { extraHeight: 160, width: 258 },
    'audio.eq': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.pitch': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.distortion': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.delay': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.reverb': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.chorus': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.flanger': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.phaser': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.tremolo': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.compressor': { extraHeight: PICTURE_HEIGHT, width: 258 },
    'audio.duck': { extraHeight: PICTURE_HEIGHT, width: 258 },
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
    'ctl.cycle': new Set(['position', 'bpm']),
    'note.arp': new Set(['position', 'bpm']),
    'audio.player': new Set(['clock', 'tempo', 'beats', 'bar']),
    'audio.decks': new Set(['clock', 'tempo', 'beats', 'bar']),
    'ctl.transport': new Set(['play', 'pause', 'stop', 'seek', 'ramp', 'unit', 'loop_from', 'loop_to', 'autoplay', 'map']),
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

/** What each of the eight rows of an `audio.decks` has: its sound, what brings it in, and what stays of it. */
const DECK_PORTS = ['in', 'go', 'level'].map((name) => Array.from({ length: 8 }, (_, i) => `${name}${i + 1}`));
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
    'audio.sampler': ['level', 'attack', 'decay', 'sustain', 'release'],
    'audio.organ': ORGAN,
    'instrument.organ': ORGAN,
    'note.steps': STEP_INPUTS,
    'ctl.morph': ['at'],
    'audio.looper': ['length'],
    'audio.decks': DECK_PORTS.slice(0, 2).flat(),
    'text.lyrics': ['lyrics'],
    'video.in': ['from', 'live'],
    'video.out': ['picture', 'name'],
};

/**
 * Inputs a live panel above the generic face draws itself, by kind, so the
 * face below gives them no dial, well or button of their own: a voice's
 * family by name, a sampler's zones, roots, gain and
 * envelope as the old Sampler card drew them, a recorder's start and stop
 * and its gate by its Record button, a microphone's mute by its button, a looper's pedals, mutes, layers and length by its tape, a
 * player's song, places, beats and loop by its wave, the rows of a Decks by their strips, a sample's crop by the handles on its waveform, a device's map by the cables
 * from its controls, a sequencer's steps by their columns, an organ's drawbars
 * and the speed of its speaker by its picture. What a hand on a
 * keyboard does to a recorded instrument, and its transposing, are for a cable.
 */
const PANEL_INPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
    'midi.in': new Set(['device', 'cc', 'map']),
    'audio.voice': new Set(['family']),
    ...forRecorded(new Set(['pedal', 'bend', 'transpose'])),
    'audio.organ': new Set(['pedal', 'bend', 'transpose', ...ORGAN]),
    'instrument.organ': new Set(['pedal', 'bend', 'transpose', ...ORGAN]),
    'audio.sampler': new Set([...SAMPLER_PORTS, ...PANEL_DIALS['audio.sampler']!]),
    'audio.recorder': new Set(['gate', 'start', 'stop']),
    'audio.looper': new Set(['press', 'record', 'play', 'stop', 'pause', 'clear', 'undo', 'drop', 'back', 'length', 'playing', 'position', 'bpm', ...Array.from({ length: LOOPER_LAYERS }, (_, i) => [looperMute(i + 1), looperLayer(i + 1)]).flat()]),
    'audio.player': new Set(['song', 'press', 'play', 'stop', 'seek', 'loop', 'cue', 'bpm', 'first']),
    'audio.decks': new Set([...DECK_PORTS.flat(), 'go', 'cut', 'bars', 'first']),
    'audio.in': new Set(['mute']),
    'audio.sample': new Set(['sample', 'start', 'end']),
    'audio.slicer': new Set(['sample', 'start', 'end']),
    'note.steps': new Set([...STEP_INPUTS, ...STEPS_CLOCK]),
    'ctl.morph': new Set(['at', ...MORPH_INPUTS]),
    'text.lyrics': new Set(['lyrics']),
    'video.in': new Set(['from', 'live']),
    'video.out': new Set(['picture', 'name']),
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
    'audio.recorder': new Set(['take', 'recording', 'length']),
    'audio.looper': new Set(['state', 'layers', 'kept', 'position', 'loop', 'level']),
    'audio.player': new Set(['playing', 'waiting', 'position', 'length', 'rate']),
    'audio.decks': new Set(['front', 'coming', 'progress', 'waiting']),
    'audio.in': new Set(['peak']),
    'audio.tuner': new Set(['key', 'cents']),
    'keys.in': new Set(['bend', 'wheel', 'sustain', 'control']),
    'midi.in': new Set(['bend', 'wheel', 'sustain', 'control']),
    'note.steps': new Set(['at']),
    'ctl.morph': new Set(['now', ...MORPH_OUTPUTS]),
    'text.lyrics': new Set(['line', 'along', 'row']),
    'video.in': new Set(['picture', 'said']),
    'video.out': new Set(['seen', 'said']),
    // The transport of the app shows where the song is.
    'ctl.transport': new Set(['playing', 'counting', 'position', 'bpm', 'bar_number', 'beat_number']),
    // Two pictures are there or they are not: that is seen on the canvas.
    'picture.same': new Set(['valid']),
    // Its lane shows them.
    'timeline.track': new Set(['recording', 'gain', 'pan', 'muted']),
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
    'keys.in': new Set(['channel', 'cc']),
    'midi.in': new Set(['channel', 'name']),
    'audio.in': new Set(['channel']),
    // At 0 it records until it is stopped.
    'audio.recorder': new Set(['seconds']),
    'audio.click': new Set(['pitch', 'length']),
    'audio.tuner': new Set(['a4']),
    // With a short delay and feedback it is a flanger, which has a card of its own.
    'audio.chorus': new Set(['delay', 'feedback']),
    'audio.gain': new Set(['glide']),
    'audio.filter': new Set(['mode']),
    'audio.slicer': new Set(['first', 'speed', 'held', 'cut']),
    'audio.eq': new Set(['mid_q']),
    'audio.pitch': new Set(['fine']),
    'audio.looper': new Set(['wet', 'dry']),
    'audio.player': new Set(['speed', 'follow', 'keylock', 'start', 'repeat', 'level']),
    'audio.decks': new Set(['start']),
    // Position and tempo follow the song with no wire.
    'ctl.cycle': new Set(['position', 'bpm']),
    'note.steps': new Set(['step', 'velocity', 'beats', 'swing']),
    'ctl.morph': new Set(['glide']),
    'text.lyrics': new Set(['position', 'per_bar', 'bpm']),
    'note.arp': new Set(['gate', 'hold', 'position', 'bpm']),
    'audio.poly': new Set(['bend', 'range', 'sustain']),
    'audio.voice': new Set(['transpose', 'pedal', 'bend', 'range']),
    'audio.string': new Set(['transpose', 'release', 'pedal']),
    'audio.synth': new Set(['pedal', 'bend', 'range', 'transpose', 'touch', 'width', 'unison', 'detune', 'spread', 'first', 'second', 'interval', 'sub', 'noise', 'resonance', 'tone', 'follow', 'drive', 'sweep', 'filter_attack', 'filter_decay', 'filter_sustain', 'vibrato', 'wobble', 'rate', 'onset', 'glide', 'mono']),
    'audio.organ': new Set(['tone', 'click', 'percussion', 'vibrato', 'drive', 'rotary', 'level']),
    ...forRecorded(new Set(['touch', 'tone', 'attack', 'release', 'percussion', 'vibrato', 'drive', 'room', 'level']), new Set(['touch', 'tone', 'attack', 'release', 'kit', 'tune', 'decay', 'snap', 'drive', 'room', 'level'])),
    // The kit is what is played: how it sounds is set when its card is open.
    'audio.drums': new Set(['tune', 'decay', 'drive', 'level']),
    'audio.sampler': new Set(['loop', 'loop_start', 'loop_end', 'pedal', 'bend', 'range', 'transpose']),
    // The picker names General MIDI's programs; a font of its own may keep presets in any bank.
    'audio.soundfont': new Set(['bank', 'preset', 'pedal', 'bend', 'range', 'transpose']),
};

/**
 * Inputs that a card's picture shows (`Nodes/drawn`), turned by its beads. Their
 * dials are in the fold, for the exact number.
 */
const PICTURED_INPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
    'audio.poly': new Set(['attack', 'release', 'level']),
    'audio.voice': new Set(['attack', 'decay', 'sustain', 'release', 'level']),
    'audio.synth': new Set(['attack', 'decay', 'sustain', 'release', 'level', 'wave', 'cutoff']),
    'audio.string': new Set(['damping', 'attack', 'level']),
    ...forRecorded(new Set(['attack', 'release', 'level']), new Set()),
    'audio.organ': new Set(ORGAN),
    'instrument.organ': new Set(ORGAN),
    'audio.gain': new Set(['gain']),
    'audio.isolator': new Set(['low', 'mid', 'high']),
    'audio.tune': new Set(['amount', 'time']),
    'audio.filter': new Set(['cutoff', 'resonance']),
    'audio.eq': new Set(['low', 'low_freq', 'mid', 'mid_freq', 'high', 'high_freq']),
    'audio.pitch': new Set(['shift', 'mix']),
    'audio.distortion': new Set(['drive', 'level']),
    'audio.delay': new Set(['time', 'feedback', 'mix']),
    'note.steps': new Set(['length']),
    'video.in': new Set(['side']),
    'audio.reverb': new Set(['size', 'damping', 'mix']),
    'audio.chorus': new Set(['rate', 'depth']),
    'audio.flanger': new Set(['rate', 'depth']),
    'audio.phaser': new Set(['rate', 'depth']),
    'audio.tremolo': new Set(['rate', 'depth']),
    'audio.compressor': new Set(['threshold', 'ratio', 'attack', 'release']),
    'audio.duck': new Set(['depth', 'release', 'level']),
    'picture.shape': new Set(['x', 'y', 'turn', 'soft', 'width', 'height', 'back']),
    'picture.text': new Set(['opacity', 'x', 'y', 'width', 'height', 'back']),
};

/** Whether an input is seen in a kind's picture. */
export function pictured(kind: string, port: string): boolean {
    return PICTURED_INPUTS[kind]?.has(port) ?? false;
}

/** Whether a kind's face keeps an input until its card is opened. */
export function folded(kind: string, port: string): boolean {
    return pictured(kind, port) || (FOLDED_INPUTS[kind]?.has(port) ?? false);
}
