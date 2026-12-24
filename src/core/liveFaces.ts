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

/** One thing for every instrument that ships, and another for those whose card is hit. A card of its own (`cards/`) comes after it. */
const forRecorded = <T>(value: T, kits = value): Record<string, T> => Object.fromEntries(RECORDED.map(({ kind }) => [kind, DRUM_KITS.has(kind) ? kits : value]));

export { PICTURE_HEIGHT };

export const LIVE_FACES: Readonly<Record<string, LiveFace>> = {
    ...forRecorded({ extraHeight: PICTURE_HEIGHT, width: 258 }, { extraHeight: 188, width: 298 }),
    ...fromCards((card) => card.panel),
};

/** The kinds that are played on their own card, with no keyboard: a drum kit is hit. */
export const PLAYED_BY_HAND: ReadonlySet<string> = new Set([...Object.keys(fromCards((card) => card.playedByHand)), ...DRUM_KITS]);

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

/** The inputs a live panel draws a control for, each with its socket. */
export const PANEL_DIALS: Readonly<Record<string, readonly string[]>> = {
    ...fromCards((card) => card.panelDials),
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
    ...forRecorded(new Set(['pedal', 'bend', 'wheel', 'transpose'])),
    ...portsFromCards((card) => card.panelInputs),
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
    ...forRecorded(new Set(['touch', 'tone', 'attack', 'release', 'percussion', 'vibrato', 'drive', 'room', 'level']), new Set(['touch', 'tone', 'attack', 'release', 'kit', 'tune', 'decay', 'snap', 'drive', 'room', 'level'])),
};

/**
 * Inputs that a card's picture shows (`Nodes/drawn`), turned by its beads. Their
 * dials are in the fold, for the exact number. Those of a recorded instrument are
 * there alone: its picture is played. A device's knobs take all of them first
 * (`deviceEdits.ts`).
 */
const PICTURED_INPUTS: Readonly<Record<string, ReadonlySet<string>>> = {
    ...forRecorded(new Set(['attack', 'release', 'level']), new Set()),
    ...portsFromCards((card) => card.pictured),
};

const GROUPS = fromCards((card) => card.groups);
const FRONT = portsFromCards((card) => card.front);

/** The dials of a kind that has too many for its card: in groups inside it, and the few that are on the card. */
export const dialGroups = (kind: string): { groups?: ReadonlyArray<[name: string, ports: readonly string[]]>; front?: ReadonlySet<string> } => ({ groups: GROUPS[kind] && Object.entries(GROUPS[kind]), front: FRONT[kind] });

/** Whether an input is seen in a kind's picture. */
export function pictured(kind: string, port: string): boolean {
    return PICTURED_INPUTS[kind]?.has(port) ?? false;
}

/** Whether a kind's face keeps an input until its card is opened. */
export function folded(kind: string, port: string): boolean {
    return pictured(kind, port) || (FOLDED_INPUTS[kind]?.has(port) ?? false);
}
