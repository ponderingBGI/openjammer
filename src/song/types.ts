// The shared v2 song document. Sources own media; clips are timeline windows.

import type { GraphSpec } from './spec';

/** A MIDI event timed relative to its source's zero. */
export interface ArrangementNote {
    id?: string;
    tick: number;
    durTick: number;
    pitch: number;
    vel?: number;
}

export type SourceId = string;

export interface SourceAncestry {
    of: SourceId;
    timeRatio: number;
    pitchRatio: number;
}

export interface AudioSource {
    id: SourceId;
    kind: 'audio';
    name: string;
    /** Hex form of the engine's content-addressed u32 AssetId. */
    assetId: string;
    path?: string;
    frames: number;
    sampleRate: number;
    channels: number;
    /** The beats a minute of what is played in it, where they are known. */
    naturalBpm?: number;
    derivedFrom?: SourceAncestry;
    /** On the core: the song's `blob:<hash>:<name>` constant that names the bytes. */
    blob?: string;
    /** On the core: a picture of the sound, 256 bytes in hex, the loudest of each part. */
    peaks?: string;
}

export interface MidiSource {
    id: SourceId;
    kind: 'midi';
    name: string;
    notes: ArrangementNote[];
    /** Natural source length; deliberately not derived from the last note. */
    lengthTick: number;
    /** How far the pitch bend was pushed as the notes were played, -1 to 1, in ticks as theirs are (`strips.ts`). */
    bend?: readonly AutomationPoint[];
    /** And the mod wheel, 0 to 1. */
    wheel?: readonly AutomationPoint[];
    derivedFrom?: SourceAncestry;
}

export type Source = AudioSource | MidiSource;

export type FadeShape = 'linear' | 'constantPower' | 'fast' | 'slow' | 'symmetric';
export interface ClipFade {
    lengthTick: number;
    shape?: FadeShape;
}
export interface ClipEnvelopePoint {
    tick: number;
    gain: number;
}

/** A POSITION / START / LENGTH window onto one source. */
export interface ArrangementClip {
    id?: string;
    sourceId: SourceId;
    startTick: number;
    lengthTick: number;
    /** Ticks for MIDI, frames for audio. Absent means zero. */
    sourceStart?: number;
    /** A loop: this many ticks from `sourceStart`, played again and again for its length (`rounds.ts`). */
    round?: number;
    /** How many ticks into the first round it begins. */
    into?: number;
    domain?: 'beats' | 'samples';
    opaque?: boolean;
    layerIndex?: number;
    mute?: boolean;
    locked?: boolean;
    gain?: number;
    envelope?: ClipEnvelopePoint[];
    fadeIn?: ClipFade;
    fadeOut?: ClipFade;
    /** Effects of the patch it alone goes through, by their nodes (`through.ts`). */
    through?: string[];
    /** What the clip it was copied from on another track went through: its own are set like those. Not kept with the song. */
    copiedThrough?: string[];
    name?: string;
}

export interface AutomationPoint {
    tick: number;
    value: number;
}

export type AutomationLaneState = 'Off' | 'Write' | 'Touch' | 'Play' | 'Latch';
export type AutomationInterpolation = 'Discrete' | 'Linear' | 'Curved' | 'Logarithmic' | 'Exponential';

export interface AutomationLane {
    id?: string;
    ref: string;
    param: number;
    points: AutomationPoint[];
    /** Wave 6 exposes Off/Play. The remaining values are reserved for recording. */
    state?: AutomationLaneState;
    /** Wave 6 authors Discrete lanes; Linear is accepted for at-frame documents. */
    interp?: AutomationInterpolation;
}

export interface ArrangementTrack {
    id?: string;
    name?: string;
    ref: string;
    /** Other instruments the same keys play, for a track being made: it plays them all. The patch holds it after that. */
    also?: string[];
    /** The instrument, or the effect it shares, to make with a track being made, as the patch writes one (`instrument.bass`), named after the track. It goes and comes back with the track. */
    voice?: string;
    /** The track a track being made was taken from: it is heard where that one is, behind effects of its own like those, and what turns its instrument turns this one's too. */
    beside?: string;
    /** What the instrument and the effects made for it are called, by those they are like, where a curve of the song names them before they are there. */
    called?: Record<string, string>;
    /** Optional authored identity tint; timeline headers fall back to the paper palette. */
    color?: string;
    /** Position-sorted; ties retain their existing order. */
    clips: ArrangementClip[];
    automation?: AutomationLane[];
    mute?: boolean;
    solo?: boolean;
    /** Mixer output gain in decibels. Unity is the absent/zero default. */
    gainDb?: number;
    /** Mixer output pan: -1 left, 0 centre, +1 right. */
    pan?: number;
    /** The group it is in: the id of the track its sound goes through (`groups.ts`). */
    into?: string;
    /** An effect stands on it that other tracks share: each lets a part of its sound go there (`core/sends.ts`), and it has no clips. */
    shared?: boolean;
    /** The tracks that let some of their sound go there from the start, for a shared one being made. The patch holds it after that. */
    hears?: string[];
    /** It stands beside the song, a finished one to compare with (`finishedSong.ts`): no part of it, and heard only when asked for. */
    aside?: boolean;
}

export type LocationKind = 'mark' | 'range' | 'section' | 'loop' | 'punch' | 'songRange';
export interface Location {
    id?: string;
    name: string;
    kind: LocationKind;
    startTick: number;
    endTick?: number;
    domain?: 'beats' | 'samples';
    locked?: boolean;
}

export interface CodeNode {
    id: string;
    faustSource: string;
    onTrack: string;
}

/** Kept opaque in Wave 1; the unified persisted history lands in a later wave. */
export interface HistoryLog {
    entries: unknown[];
    cursor: number;
    cleanCursor: number;
    baseHash: string;
}

/** A place in the song from which it goes at another tempo. */
export interface SongTempo {
    tick: number;
    bpm: number;
    /** It goes little by little to the tempo of the next one, and does not hold. */
    glide?: boolean;
}

/** A meter of a song, from the bar line at `tick` on: 7/8 is seven beats, each an eighth. */
export interface SongMeter {
    tick: number;
    beats: number;
    unit: number;
}

export interface Arrangement {
    name: string;
    schemaVersion?: number;
    /** Next in-band minted-id counter. */
    idCounter?: number;
    /** The tempo it begins at. */
    tempoBpm: number;
    /** Where its tempo changes, from the beginning on. Absent, it keeps the one it begins at. */
    tempos?: SongTempo[];
    ppq?: number;
    /** The key it is set to, such as `C minor` (`music/key.ts`). Absent, it is found from the notes. */
    key?: string;
    /** The meter it begins in. */
    timeSignature?: [number, number];
    /** Where its meter changes, from the beginning on. Absent, it keeps the one it begins in. */
    meters?: SongMeter[];
    sampleRate?: number;
    blockSize?: number;
    sources?: Record<SourceId, Source>;
    locations?: Location[];
    graph: GraphSpec;
    tracks: ArrangementTrack[];
    codeNodes?: CodeNode[];
    history?: HistoryLog;
}
