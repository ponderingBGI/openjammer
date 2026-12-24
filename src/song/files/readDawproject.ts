/**
 * A DAWproject read into tracks for a song: a project of Bitwig Studio, Studio
 * One, Cubase or any other program that writes the format
 * (https://github.com/bitwig/dawproject, version 1.0). Its groups, levels,
 * lines of level and pan, clips with their loops and fades, notes, sounds and
 * marks come along. Its plugins and its clip launcher do not. A set of Ableton
 * Live is said again in this format first (`readLiveSet.ts`), and read here too.
 *
 * The format lets a timeline lie in a timeline, each with a beginning, a unit
 * and a loop of its own. Here all of it is laid out in beats of the song first.
 */

import { TRACK_GAIN_MAX_DB, dbFromGain } from '../automation';
import type { FileSet } from '../../utils/fileSet';
import { partOfLine } from '../envelope';
import { buildTempoMap, secondsToTick, tempoAt, tickToSeconds, tidyMeters, tidyTempos } from '../tempoMap';
import type { ArrangementNote, AutomationPoint, ClipEnvelopePoint, SongMeter, SongTempo } from '../types';
import { levelsOf, swellFrom } from './level';

/** A clip as it goes on a track, in ticks of the song. */
export interface DawClip {
    startTick: number;
    lengthTick: number;
    name?: string;
    mute?: boolean;
    gain?: number;
    /** The line its gain follows, from its start on. */
    envelope?: ClipEnvelopePoint[];
    fadeIn?: number;
    fadeOut?: number;
    round?: number;
    into?: number;
    /** What it plays: notes from `start`, in ticks, or one of the project's sounds from `start`, in seconds. */
    plays: { notes: DawNotes; start: number } | { sound: string; start: number };
}

/** The notes of one clip or more. */
export interface DawNotes {
    notes: ArrangementNote[];
    lengthTick: number;
}

export interface DawTrack {
    id: string;
    name: string;
    color?: string;
    gainDb: number;
    pan: number;
    mute: boolean;
    solo: boolean;
    /** The track its sound goes through. */
    into?: string;
    /** What its instrument there is called. */
    instrument?: string;
    clips: DawClip[];
    level?: DawLine;
    place?: DawLine;
}

/** A line of its level, in decibels, or of its place, from -1 to 1. */
export interface DawLine {
    points: AutomationPoint[];
    /** Each value holds until the next. */
    steps: boolean;
}

/** A sound of a project, read when its turn comes. */
export interface DawSound {
    name: string;
    read(): Promise<Uint8Array>;
    /** By how many semitones it is higher than its file, and as much shorter. */
    tune?: number;
}

export interface DawProject {
    name?: string;
    tempoBpm?: number;
    /** Its tempos, where they change. */
    tempos?: SongTempo[];
    timeSignature?: [number, number];
    /** Its meters, where they change. */
    meters?: SongMeter[];
    /** A group comes before what goes into it. */
    tracks: DawTrack[];
    marks: Array<{ tick: number; name: string }>;
    /** The sounds the clips play, by what the clips call them. */
    sounds: Map<string, DawSound>;
    /** The beats a minute each of them was made at that goes with the song's tempo. The others play at their own speed. */
    paces: Map<string, number>;
    /** What it has that a song has no place for, in words for the player. */
    lost: string[];
    /** The sounds its clips play that are not there, by the names of their files. */
    missing: string[];
}

type Unit = 'beats' | 'seconds';

/** What a program calls a track that nobody named. */
const UNNAMED = /^(\d+[- ])?(audio|midi|inst|instrument|track|group)?[- ]?\d*$/i;
/** Rounds of a loop laid out one by one: the most a clip has. */
const MOST_ROUNDS = 4096;
/** Beats closer than this are the same. */
const NEAR = 1e-4;
/** Two tempos of a sound closer than this are one. */
const SAME_TEMPO = 0.005;
/** A sound that gets further than this from the beat it was put on, in seconds, is heard to. */
const OFF = 0.02;

const childrenOf = (el: Element | undefined, name?: string): Element[] => [...el?.children ?? []].filter((one) => name === undefined || one.localName === name);
const childOf = (el: Element | undefined, name: string): Element | undefined => childrenOf(el, name)[0];
const numberOf = (el: Element | undefined, name: string): number | undefined => {
    const said = el?.getAttribute(name);
    const value = said ? Number(said) : NaN;
    return Number.isFinite(value) ? value : undefined;
};
const unitOf = (el: Element, attribute: string, otherwise: Unit): Unit => {
    const said = el.getAttribute(attribute);
    return said === 'beats' || said === 'seconds' ? said : otherwise;
};
const TIMELINES: ReadonlySet<string> = new Set(['Lanes', 'Notes', 'Clips', 'Warps', 'Audio']);
/** The timeline a clip or a warp plays: what is in it, or, for a twin of another clip, what that one has. */
const contentOf = (el: Element, byId: ReadonlyMap<string, Element>): Element | undefined =>
    childrenOf(el).find(({ localName }) => TIMELINES.has(localName)) ?? byId.get(el.getAttribute('reference') ?? '');

/** What is multiplied by a level, whatever unit says it. */
const gainIn = (value: number, unit: string | null): number => (unit === 'decibel' ? 10 ** (value / 20) : unit === 'percent' ? value / 100 : value);
/** A place from -1 to 1, whatever unit says it. */
const placeIn = (value: number, unit: string | null): number => Math.max(-1, Math.min(1, unit === 'linear' ? value : (unit === 'percent' ? value / 100 : value) * 2 - 1));

/** A stretch of time in which a clip plays its content from `content` on. All in beats. */
interface Stretch {
    from: number;
    to: number;
    content: number;
}

/** A clip's window, in beats. */
interface Window {
    start: number;
    length: number;
    play: number;
    loop?: { start: number; end: number };
    fadeIn: number;
    fadeOut: number;
}

/** A piece of a sound where it is heard, in beats of the timeline that was asked. */
interface Piece {
    from: number;
    to: number;
    sound: string;
    /** Where in the sound it begins, in seconds. */
    start: number;
    gain: number;
    /** The line its gain follows, on the same timeline. */
    swell?: Swell;
    mute: boolean;
    /** The beats a minute it was made at, when it goes with the song's. */
    bpm?: number;
    /** It was stretched more here and less there. */
    uneven?: boolean;
    /** By how many semitones it is higher than its file. */
    tune?: number;
    name?: string;
    fadeIn?: number;
    fadeOut?: number;
}

type Swell = Array<{ beat: number; gain: number }>;

interface Struck {
    from: number;
    to: number;
    pitch: number;
    vel: number;
}

/** A song whose tempo changes: its beats, its seconds, and how fast it is at a beat. */
interface Clock {
    beats(seconds: number): number;
    seconds(beat: number): number;
    bpm(beat: number): number;
}

function clockOf(tempos: SongTempo[], ppq: number): Clock {
    const song = { ppq, tempoBpm: tempos[0]!.bpm, tempos };
    const map = buildTempoMap(song);
    // Before the song it is as fast as it begins.
    const rate = song.tempoBpm / 60;
    return {
        beats: (seconds) => (seconds < 0 ? seconds * rate : secondsToTick(map, seconds) / ppq),
        seconds: (beat) => (beat < 0 ? beat / rate : tickToSeconds(map, beat * ppq)),
        bpm: (beat) => tempoAt(song, Math.max(0, beat * ppq)),
    };
}

/** Everything in a project that counts time, laid out in beats: at one tempo, or by a clock from the second `zero` of the song on. */
class Layout {
    /** Sounds that lie outside of the file. */
    readonly outside: Set<string>;
    private readonly byId: ReadonlyMap<string, Element>;
    private readonly bpm: number;
    private readonly clock: Clock | undefined;
    private readonly zero: number;
    constructor(byId: ReadonlyMap<string, Element>, bpm: number, clock?: Clock, zero = 0, outside = new Set<string>()) {
        this.byId = byId;
        this.bpm = bpm;
        this.clock = clock;
        this.zero = zero;
        this.outside = outside;
    }

    beats(value: number, unit: Unit): number {
        if (unit === 'beats') return value;
        return this.clock ? this.clock.beats(this.zero + value) - this.clock.beats(this.zero) : (value * this.bpm) / 60;
    }

    private seconds(beats: number): number {
        return this.clock ? this.clock.seconds(this.clock.beats(this.zero) + beats) - this.zero : (beats * 60) / this.bpm;
    }

    /** The layout of what a clip plays, whose seconds pass as the song's do from where the clip begins. */
    inside(clip: Element, unit: Unit): Layout {
        const { clock } = this;
        if (!clock) return this;
        const [time, play] = [numberOf(clip, 'time') ?? 0, numberOf(clip, 'playStart') ?? 0];
        const begins = this.zero + (unit === 'seconds' ? time : this.seconds(time));
        const beat = clock.beats(begins);
        const zero = unitOf(clip, 'contentTimeUnit', unit) === 'seconds' ? begins - play : clock.seconds(beat - play);
        return new Layout(this.byId, clock.bpm(beat), clock, zero, this.outside);
    }

    windowOf(clip: Element, unit: Unit, inside = this.inside(clip, unit)): Window {
        const inner = unitOf(clip, 'contentTimeUnit', unit);
        const at = (name: string) => {
            const value = numberOf(clip, name);
            return value === undefined ? undefined : inside.beats(value, inner);
        };
        const fades = unitOf(clip, 'fadeTimeUnit', unit);
        const long = (value: number) => (fades === 'seconds' ? (value * inside.bpm) / 60 : value);
        const fadeIn = long(numberOf(clip, 'fadeInTime') ?? 0);
        // One that crosses into the clip before it begins that much earlier.
        const early = Math.max(0, -fadeIn);
        const play = at('playStart') ?? 0;
        const [time, said] = [numberOf(clip, 'time') ?? 0, numberOf(clip, 'duration')];
        const start = this.beats(time, unit);
        const length = said === undefined ? Math.max(0, (at('playStop') ?? play) - play) : this.beats(time + said, unit) - start;
        const [loopStart, loopEnd] = [at('loopStart') ?? 0, at('loopEnd')];
        // Many programs say a loop of every clip: it is one only when it comes round.
        const loops = loopEnd !== undefined && loopEnd > loopStart + NEAR && play < loopEnd && play + length > loopEnd + NEAR;
        return {
            start: start - early,
            length: length + early,
            play: play - early,
            ...(loops ? { loop: { start: loopStart, end: loopEnd } } : {}),
            fadeIn: Math.abs(fadeIn),
            fadeOut: Math.abs(long(numberOf(clip, 'fadeOutTime') ?? 0)),
        };
    }

    /** What a window plays of its content, one time round after another. */
    stretchesOf({ start, length, play, loop }: Window): Stretch[] {
        const end = start + length;
        if (!loop) return [{ from: start, to: end, content: play }];
        const all: Stretch[] = [];
        for (let from = start, content = play; from < end - NEAR && all.length < MOST_ROUNDS; content = loop.start) {
            const to = Math.min(end, from + loop.end - content);
            all.push({ from, to, content });
            from = to;
        }
        return all;
    }

    /** The sounds a timeline plays between two of its beats. */
    soundsIn(el: Element, unit: Unit, from: number, to: number): Piece[] {
        const own = unitOf(el, 'timeUnit', unit);
        switch (el.localName) {
            case 'Audio': {
                const file = childOf(el, 'File');
                const path = file?.getAttribute('path');
                if (!path) return [];
                if (file!.getAttribute('external') === 'true') {
                    this.outside.add(path);
                    return [];
                }
                const [first, last] = [Math.max(0, from), Math.min(to, this.beats(numberOf(el, 'duration') ?? Infinity, 'seconds'))];
                return last > first + NEAR ? [{ from: first, to: last, sound: path, start: this.seconds(first), gain: 1, mute: false }] : [];
            }
            case 'Warps':
                return this.warped(el, own, from, to);
            case 'Lanes': {
                // A line of gain beside the sounds is their level.
                const said = (expression: string) => childrenOf(el, 'Points').filter((points) => childOf(points, 'Target')?.getAttribute('expression') === expression);
                const lines = said('gain').map((points) => this.gains(points, own)).filter((line) => line.length);
                const gain = lines.reduce((all, line) => (line.length === 1 ? all * line[0]!.gain : all), 1);
                const swell = lines.find((line) => line.length > 1);
                // How high it is may change on the way there: here it stays as it begins.
                const tune = said('transpose').reduce((all, points) => all + (numberOf(childOf(points, 'RealPoint'), 'value') ?? 0), 0);
                return childrenOf(el).filter(({ localName }) => TIMELINES.has(localName)).flatMap((lane) => this.soundsIn(lane, own, from, to))
                    .map((piece) => ({ ...piece, gain: piece.gain * gain, ...(swell && !piece.swell ? { swell } : {}), ...(tune ? { tune: (piece.tune ?? 0) + tune } : {}) }));
            }
            case 'Clips':
                return childrenOf(el, 'Clip').flatMap((clip) => this.soundsOfClip(clip, own, from, to));
            default:
                return [];
        }
    }

    /** A line of gain by its beats: one point when it stays at one level. A value that holds is said once more where the next begins. */
    private gains(points: Element, unit: Unit): Swell {
        const own = unitOf(points, 'timeUnit', unit);
        const line = childrenOf(points, 'RealPoint').map((point) => ({
            beat: this.beats(numberOf(point, 'time') ?? 0, own), gain: gainIn(numberOf(point, 'value') ?? 1, points.getAttribute('unit')), holds: point.getAttribute('interpolation') !== 'linear',
        })).sort((a, b) => a.beat - b.beat);
        if (line.every(({ gain }) => gain === line[0]!.gain)) return line.slice(0, 1);
        return line.flatMap(({ beat, gain, holds }, at) => (holds && line[at + 1] ? [{ beat, gain }, { beat: line[at + 1]!.beat, gain }] : [{ beat, gain }]));
    }

    /** The sounds of one clip, on the timeline it lies on. */
    soundsOfClip(clip: Element, unit: Unit, from = -Infinity, to = Infinity): Piece[] {
        const content = contentOf(clip, this.byId);
        if (!content) return [];
        const inside = this.inside(clip, unit);
        const window = this.windowOf(clip, unit, inside);
        const inner = unitOf(clip, 'contentTimeUnit', unit);
        const [name, mute] = [clip.getAttribute('name') || undefined, clip.getAttribute('enable') === 'false'];
        const end = window.start + window.length;
        return this.stretchesOf(window).flatMap((stretch) => {
            const [first, last] = [Math.max(from, stretch.from), Math.min(to, stretch.to)];
            if (last <= first + NEAR) return [];
            const by = stretch.from - stretch.content;
            return inside.soundsIn(content, inner, first - by, last - by).map((piece): Piece => {
                const at = { ...piece, from: piece.from + by, to: piece.to + by };
                return {
                    ...at,
                    ...(piece.swell ? { swell: piece.swell.map(({ beat, gain }) => ({ beat: beat + by, gain })) } : {}),
                    name: name ?? piece.name,
                    mute: mute || piece.mute,
                    ...(window.fadeIn && Math.abs(at.from - window.start) < NEAR ? { fadeIn: window.fadeIn } : {}),
                    ...(window.fadeOut && Math.abs(at.to - end) < NEAR ? { fadeOut: window.fadeOut } : {}),
                };
            });
        });
    }

    /** Sounds put on beats by points that say which moment of them falls where. */
    private warped(el: Element, unit: Unit, from: number, to: number): Piece[] {
        const inner = unitOf(el, 'contentTimeUnit', unit);
        const content = contentOf(el, this.byId);
        // The points say themselves how its seconds pass.
        const even = new Layout(this.byId, this.bpm, undefined, 0, this.outside);
        const points = childrenOf(el, 'Warp').map((warp) => ({ out: this.beats(numberOf(warp, 'time') ?? 0, unit), in: even.beats(numberOf(warp, 'contentTime') ?? 0, inner) }))
            .sort((a, b) => a.out - b.out).filter((point, at, all) => !at || (point.out > all[at - 1]!.out && point.in > all[at - 1]!.in));
        if (!content) return [];
        if (points.length < 2) return even.soundsIn(content, inner, from, to);
        /** Past the points it goes on as between the last two. */
        const across = (value: number, a: 'in' | 'out', b: 'in' | 'out') => {
            if (!Number.isFinite(value)) return value;
            const at = Math.max(1, points.findIndex((point) => point[a] >= value) < 0 ? points.length - 1 : points.findIndex((point) => point[a] >= value));
            const [one, two] = [points[at - 1]!, points[at]!];
            return one[b] + ((value - one[a]) * (two[b] - one[b])) / (two[a] - one[a]);
        };
        return even.soundsIn(content, inner, across(from, 'out', 'in'), across(to, 'out', 'in')).map((piece) => {
            const at = {
                ...piece, from: across(piece.from, 'in', 'out'), to: across(piece.to, 'in', 'out'),
                ...(piece.swell ? { swell: piece.swell.map(({ beat, gain }) => ({ beat: across(beat, 'in', 'out'), gain })) } : {}),
            };
            const [long, beats] = [((piece.to - piece.from) * 60) / (piece.bpm ?? this.bpm), at.to - at.from];
            if (!Number.isFinite(long)) return at;
            // Evenly from its first beat to its last: is it anywhere far from where a point puts it?
            const uneven = points.some((point) => point.out > at.from && point.out < at.to && Math.abs((point.in - piece.from) / (piece.to - piece.from) - (point.out - at.from) / beats) * long > OFF);
            return { ...at, bpm: (beats * 60) / long, ...(uneven || piece.uneven ? { uneven: true } : {}) };
        });
    }

    /** The notes a timeline has between two of its beats: one that began before is there from the first. */
    notesIn(el: Element, unit: Unit, from: number, to: number): Struck[] {
        const own = unitOf(el, 'timeUnit', unit);
        switch (el.localName) {
            case 'Notes':
                return childrenOf(el, 'Note').flatMap((note): Struck[] => {
                    const at = this.beats(numberOf(note, 'time') ?? 0, own);
                    const [first, last] = [Math.max(from, at), Math.min(to, at + this.beats(numberOf(note, 'duration') ?? 0, own))];
                    const pitch = numberOf(note, 'key') ?? -1;
                    if (last <= first || pitch < 0 || pitch > 127) return [];
                    return [{ from: first, to: last, pitch: Math.round(pitch), vel: Math.max(1, Math.min(127, Math.round((numberOf(note, 'vel') ?? 0.8) * 127))) }];
                });
            case 'Lanes':
                return childrenOf(el).filter(({ localName }) => TIMELINES.has(localName)).flatMap((lane) => this.notesIn(lane, own, from, to));
            case 'Clips':
                return childrenOf(el, 'Clip').flatMap((clip) => {
                    const content = contentOf(clip, this.byId);
                    if (!content || clip.getAttribute('enable') === 'false') return [];
                    const inside = this.inside(clip, own);
                    return this.stretchesOf(this.windowOf(clip, own, inside)).flatMap((stretch) => {
                        const by = stretch.from - stretch.content;
                        const [first, last] = [Math.max(from, stretch.from), Math.min(to, stretch.to)];
                        return last <= first ? [] : inside.notesIn(content, unitOf(clip, 'contentTimeUnit', own), first - by, last - by).map((note) => ({ ...note, from: note.from + by, to: note.to + by }));
                    });
                });
            default:
                return [];
        }
    }
}


/** The meters a line of them says, from the one the project begins in on. */
function metersOf(line: Element | undefined, begins: Element | undefined, layout: Layout, ppq: number): SongMeter[] {
    const said = (point: Element | undefined, beat: number): SongMeter[] => {
        const [beats, unit] = [numberOf(point, 'numerator'), numberOf(point, 'denominator')];
        return beats && unit && beats <= 64 && unit <= 64 && Number.isInteger((4 * ppq) / unit) ? [{ tick: Math.round(beat * ppq), beats, unit }] : [];
    };
    // Cubase says in `unit` that its line is in seconds.
    const unit = line && (line.getAttribute('unit') === 'seconds' ? 'seconds' : unitOf(line, 'timeUnit', 'beats'));
    const later = childrenOf(line, 'TimeSignaturePoint').flatMap((point) => said(point, layout.beats(numberOf(point, 'time') ?? 0, unit!)));
    return later.some(({ tick }) => tick === 0) ? later : [...said(begins, 0), ...later];
}

/** The tempos a line of them says, each held up to the next or on its way to it. */
function temposOf(line: Element | undefined, ppq: number): { first?: number; changes?: SongTempo[] } {
    const points = childrenOf(line, 'RealPoint').map((point) => ({ time: numberOf(point, 'time') ?? 0, bpm: numberOf(point, 'value') ?? 0, glide: point.getAttribute('interpolation') === 'linear' }))
        .filter(({ bpm }) => bpm > 0).sort((a, b) => a.time - b.time);
    if (!line || !points.length) return {};
    const inSeconds = unitOf(line, 'timeUnit', 'beats') === 'seconds';
    let beat = points[0]!.time * (inSeconds ? points[0]!.bpm / 60 : 1);
    const said = points.map(({ time, bpm, glide }, index): SongTempo => {
        const before = points[index - 1];
        if (before) beat += (time - before.time) * (inSeconds ? (before.glide ? (before.bpm + bpm) / 2 : before.bpm) / 60 : 1);
        // The first of two at one place is where a glide arrives, right before the jump.
        const jumps = points[index + 1]?.time === time;
        return { tick: Math.max(0, Math.round(beat * ppq) - (jumps ? 1 : 0)), bpm, ...(glide && !jumps ? { glide } : {}) };
    });
    const changes = tidyTempos(said);
    return { first: said[0]!.bpm, ...(changes ? { changes } : {}) };
}

/** Read a DAWproject into tracks of `ppq` ticks a beat. Throws, in words for the player, when it is none. */
export async function readDawproject(files: FileSet | null, ppq = 960): Promise<DawProject> {
    const xmlOf = async (name: string) => {
        const path = files?.paths.find((one) => one.toLowerCase() === name);
        return path === undefined ? undefined : new DOMParser().parseFromString(new TextDecoder().decode(await files!.read(path)), 'application/xml');
    };
    const project = (await xmlOf('project.xml'))?.documentElement;
    if (project?.localName !== 'Project') throw new Error('it is not a DAWproject');
    const name = (await xmlOf('metadata.xml'))?.querySelector('Title')?.textContent?.trim();
    return { ...(name ? { name } : {}), ...readProject(project, files!, ppq) };
}

/** The tracks a project's XML has, with the sounds that lie in `files`. */
export function readProject(project: Element, files: FileSet, ppq = 960): DawProject {
    const byId = new Map([...project.querySelectorAll('[id]')].map((el) => [el.getAttribute('id')!, el]));
    const arrangement = childOf(project, 'Arrangement');
    const transport = childOf(project, 'Transport');
    const lost: string[] = [];

    const tempos = temposOf(childOf(arrangement, 'TempoAutomation'), ppq);
    const tempoBpm = tempos.changes?.[0]!.bpm ?? tempos.first ?? numberOf(childOf(transport, 'Tempo'), 'value');
    const layout = new Layout(byId, tempoBpm ?? 120, tempos.changes && clockOf(tempos.changes, ppq));
    const meters = metersOf(childOf(arrangement, 'TimeSignatureAutomation'), childOf(transport, 'TimeSignature'), layout, ppq);
    const [meter] = meters;
    const changes = tidyMeters(meters, ppq);

    const ticks = (beats: number) => Math.round(beats * ppq);

    const tracks: DawTrack[] = [];
    /** Each track by its element, and by its own channel. */
    const known = new Map<Element, DawTrack>();
    const channels = new Map<Element, DawTrack>();
    const isMaster = (el: Element) => childOf(el, 'Channel')?.getAttribute('role') === 'master' && !childOf(el, 'Track');
    const collect = (el: Element, parent: DawTrack | undefined) => {
        // What was a project of Reaper has the channel of a folder on a track in it.
        const strip = childOf(el, 'Channel') ? undefined : childrenOf(el, 'Track').find(isMaster);
        const channel = childOf(strip ?? el, 'Channel');
        const [volume, pan] = [childOf(channel, 'Volume'), childOf(channel, 'Pan')];
        const color = /^#[0-9a-f]{6}/i.exec(el.getAttribute('color') ?? '')?.[0];
        const track: DawTrack = {
            id: `t${tracks.length}`,
            name: el.getAttribute('name') || `Track ${tracks.length + 1}`,
            ...(color ? { color: color.toLowerCase() } : {}),
            gainDb: volume ? dbFromGain(gainIn(numberOf(volume, 'value') ?? 1, volume.getAttribute('unit'))) : 0,
            pan: pan ? placeIn(numberOf(pan, 'value') ?? 0.5, pan.getAttribute('unit')) : 0,
            mute: childOf(channel, 'Mute')?.getAttribute('value') === 'true',
            solo: channel?.getAttribute('solo') === 'true',
            clips: [],
        };
        const device = childrenOf(childOf(channel, 'Devices')).find((one) => one.getAttribute('deviceRole') === 'instrument');
        const instrument = [device?.getAttribute('name'), device?.getAttribute('deviceName')].filter(Boolean).join(' ');
        if (instrument) track.instrument = instrument;
        known.set(el, track);
        if (strip) known.set(strip, track);
        tracks.push(track);
        if (channel) channels.set(channel, track);
        // A folder with no channel only keeps tracks together: their sound does not go through it.
        const group = channel ? track : parent;
        if (parent) track.into = parent.id;
        for (const inner of childrenOf(el, 'Track')) if (inner !== strip) collect(inner, group);
    };
    // Bitwig calls the channel of a group a master as well: the song's own has no tracks in it.
    for (const el of childrenOf(childOf(project, 'Structure'), 'Track')) if (!isMaster(el)) collect(el, undefined);

    let uneven = 0;
    /** By sound, how many ticks of it are played at which tempo of its own, and in how many clips; 0 where it plays at its own speed. */
    const paces = new Map<string, Array<{ bpm: number; ticks: number; clips: number }>>();
    const paced = ({ sound, bpm = 0, from, to }: Piece) => {
        const all = paces.get(sound) ?? [];
        paces.set(sound, all);
        let one = all.find((other) => Math.abs(other.bpm - bpm) <= bpm * SAME_TEMPO);
        if (!one) all.push(one = { bpm, ticks: 0, clips: 0 });
        one.ticks += ticks(to - from);
        one.clips += 1;
    };
    const has = new Set(files.paths);
    const sounds = new Map<string, DawSound>();
    const missing = new Set<string>();
    /** A piece of a sound that is tuned is one of another sound, that much shorter, stretched back to where it was. */
    const tuned = (piece: Piece): Piece => {
        const { sound: path, tune } = piece;
        const sound = tune ? `${path}\n${tune}` : path;
        if (has.has(path)) sounds.set(sound, { name: path.split('/').at(-1)!, read: () => files.read(path), ...(tune ? { tune } : {}) });
        else missing.add(path);
        const shorter = 2 ** ((tune ?? 0) / 12);
        return tune ? { ...piece, sound, start: piece.start / shorter, bpm: (piece.bpm ?? tempoBpm ?? 120) * shorter } : piece;
    };
    const soundClip = (one: Piece): DawClip => {
        const piece = tuned(one);
        if (piece.uneven) uneven += 1;
        paced(piece);
        const startTick = Math.max(0, ticks(piece.from));
        const line = piece.swell && partOfLine(swellFrom(piece.swell.map(({ beat, gain }) => ({ tick: ticks(beat) - startTick, value: gain }))), 0, Math.max(1, ticks(piece.to) - startTick));
        return {
            startTick,
            lengthTick: Math.max(1, ticks(piece.to) - startTick),
            ...(piece.name ? { name: piece.name } : {}),
            ...(piece.mute ? { mute: true } : {}),
            ...(Math.abs(piece.gain - 1) > 1e-6 ? { gain: piece.gain } : {}),
            ...(line?.length ? { envelope: line.map(({ tick, gain }) => ({ tick: Math.round(tick), gain })) } : {}),
            ...(piece.fadeIn ? { fadeIn: ticks(piece.fadeIn) } : {}),
            ...(piece.fadeOut ? { fadeOut: ticks(piece.fadeOut) } : {}),
            plays: { sound: piece.sound, start: piece.start },
        };
    };

    /** A clip's sounds: where one sound fills a whole loop it stays one clip that comes round. */
    const soundsOf = (clip: Element, unit: Unit): DawClip[] => {
        const pieces = layout.soundsOfClip(clip, unit);
        const inside = layout.inside(clip, unit);
        const { start, length, play, loop } = layout.windowOf(clip, unit, inside);
        const content = contentOf(clip, byId);
        if (loop && content && play >= loop.start - NEAR) {
            const [round, ...more] = inside.soundsIn(content, unitOf(clip, 'contentTimeUnit', unit), loop.start, loop.end);
            if (round && !more.length && !round.swell && round.from < loop.start + NEAR && round.to > loop.end - NEAR) {
                const last = pieces.at(-1)!;
                const whole = soundClip({ ...pieces[0]!, to: start + length, start: round.start, ...(round.bpm ? { bpm: round.bpm } : {}), ...(last.fadeOut ? { fadeOut: last.fadeOut } : {}) });
                const into = ticks(play - loop.start);
                return [{ ...whole, round: ticks(loop.end - loop.start), ...(into > 0 ? { into } : {}) }];
            }
        }
        return pieces.map(soundClip);
    };

    /** A clip's notes. They are there whole, also what its window hides, to be pulled out. */
    const notesOf = (clip: Element, unit: Unit): DawClip[] => {
        const content = contentOf(clip, byId);
        const inside = layout.inside(clip, unit);
        const { start, length, play, loop } = layout.windowOf(clip, unit, inside);
        const base = Math.min(0, play, loop?.start ?? 0);
        const struck = content ? inside.notesIn(content, unitOf(clip, 'contentTimeUnit', unit), base, Infinity) : [];
        if (!struck.length) return [];
        const notes = struck.map((note) => ({ tick: ticks(note.from - base), durTick: Math.max(1, ticks(note.to - base) - ticks(note.from - base)), pitch: note.pitch, vel: note.vel })).sort((a, b) => a.tick - b.tick || a.pitch - b.pitch);
        const source: DawNotes = { notes, lengthTick: notes.reduce((end, { tick, durTick }) => Math.max(end, tick + durTick), ticks((loop?.end ?? play + length) - base)) };
        const look = { ...(clip.getAttribute('name') ? { name: clip.getAttribute('name')! } : {}), ...(clip.getAttribute('enable') === 'false' ? { mute: true } : {}) };
        const part = (from: number, to: number, content_: number): DawClip => ({ startTick: Math.max(0, ticks(from)), lengthTick: Math.max(1, ticks(to) - Math.max(0, ticks(from))), ...look, plays: { notes: source, start: ticks(content_ - base) } });
        if (!loop) return [part(start, start + length, play)];
        // What it plays before it first comes to its loop is a clip of its own.
        const first = play < loop.start - NEAR ? start + loop.end - play : start;
        const into = first === start ? ticks(play - loop.start) : 0;
        return [
            ...(first > start ? [part(start, first, play)] : []),
            { ...part(first, start + length, loop.start), round: ticks(loop.end - loop.start), ...(into > 0 ? { into } : {}) },
        ];
    };

    /** A line of a track's level or place. */
    const lineOf = (points: Element, unit: Unit) => {
        const parameter = byId.get(childOf(points, 'Target')?.getAttribute('parameter') ?? '');
        const track = parameter?.parentElement ? channels.get(parameter.parentElement) : undefined;
        const level = parameter?.localName === 'Volume';
        if (!track || (!level && parameter?.localName !== 'Pan')) return;
        const own = unitOf(points, 'timeUnit', unit);
        const said = points.getAttribute('unit') ?? parameter!.getAttribute('unit');
        const line = childrenOf(points, 'RealPoint').map((point) => {
            const value = numberOf(point, 'value') ?? 0;
            return { tick: Math.max(0, ticks(layout.beats(numberOf(point, 'time') ?? 0, own))), value: level ? gainIn(value, said) : placeIn(value, said), holds: point.getAttribute('interpolation') !== 'linear' };
        }).sort((a, b) => a.tick - b.tick);
        if (!line.length) return;
        const steps = line.every(({ holds }, at) => holds || at === line.length - 1);
        // Where only some of it holds, a value that does is said once more right where the next begins.
        const all = line.flatMap(({ tick, value, holds }, at) => (steps || !holds || !line[at + 1] ? [{ tick, value }] : [{ tick, value }, { tick: line[at + 1]!.tick, value }]));
        if (level) track.level = { points: levelsOf(all, steps), steps };
        else track.place = { points: all, steps };
    };

    /** Everything of the arrangement, on the track it is on. */
    const lay = (el: Element, unit: Unit, above: DawTrack | undefined) => {
        const own = unitOf(el, 'timeUnit', unit);
        const track = known.get(byId.get(el.getAttribute('track') ?? '')!) ?? above;
        if (el.localName === 'Lanes') for (const inner of childrenOf(el)) lay(inner, own, track);
        else if (el.localName === 'Points') lineOf(el, own);
        else if (track && el.localName === 'Clips') track.clips.push(...childrenOf(el, 'Clip').flatMap((clip) => [...notesOf(clip, own), ...soundsOf(clip, own)]));
        else if (track && TIMELINES.has(el.localName)) {
            // Notes or a sound with no clip around them are one from the beginning.
            const struck = layout.notesIn(el, own, 0, Infinity);
            const notes = struck.map((note) => ({ tick: ticks(note.from), durTick: Math.max(1, ticks(note.to) - ticks(note.from)), pitch: note.pitch, vel: note.vel }));
            const end = notes.reduce((last, { tick, durTick }) => Math.max(last, tick + durTick), 0);
            if (notes.length) track.clips.push({ startTick: 0, lengthTick: end, plays: { notes: { notes, lengthTick: end }, start: 0 } });
            track.clips.push(...layout.soundsIn(el, own, 0, Infinity).map(soundClip));
        }
    };
    const lanes = childOf(arrangement, 'Lanes');
    if (lanes) lay(lanes, 'beats', undefined);

    const markers = childOf(arrangement, 'Markers') ?? childOf(lanes, 'markers') ?? childOf(lanes, 'Markers');
    const marks = markers ? childrenOf(markers, 'Marker').map((mark) => ({ tick: Math.max(0, ticks(layout.beats(numberOf(mark, 'time') ?? 0, unitOf(markers, 'timeUnit', lanes?.contains(markers) ? unitOf(lanes, 'timeUnit', 'beats') : 'beats')))), name: mark.getAttribute('name') ?? '' })) : [];

    // A sound of the song has one tempo of its own: the one most of it is played at.
    const bpms = new Map<string, number>();
    let others = 0;
    for (const [sound, all] of paces) {
        if (!sounds.has(sound)) continue;
        const { bpm } = all.reduce((most, one) => (one.ticks > most.ticks ? one : most));
        if (bpm) bpms.set(sound, Number(bpm.toFixed(4)));
        // At the song's one tempo it is heard the same either way.
        const heard = (one: number) => one || (tempos.changes ? 0 : tempoBpm ?? 120);
        for (const one of all) if (Math.abs(heard(one.bpm) - heard(bpm)) > heard(bpm) * SAME_TEMPO) others += one.clips;
    }
    if (others) lost.push(`${others === 1 ? 'A clip plays its sound' : `${others} clips play their sound`} faster or slower there than most of that sound, and like the rest of it here.`);
    if (uneven) lost.push(`${uneven === 1 ? 'A sound was' : `${uneven} sounds were`} stretched more in one place than in another there, and ${uneven === 1 ? 'is' : 'are'} evenly here.`);
    /** Those that played something, and nothing that is here. */
    const silenced = new Set(tracks.filter(({ clips }) => clips.length).map(({ id }) => id));
    for (const track of tracks) track.clips = track.clips.filter(({ plays }) => !('sound' in plays) || sounds.has(plays.sound));

    // Tracks with nothing on them stay behind, and groups with nothing in them.
    const kept = new Set<string>();
    for (const track of [...tracks].reverse()) if (track.clips.length || kept.has(track.id)) for (const id of [track.id, track.into]) if (id !== undefined) kept.add(id);

    const holders = new Set([...known].filter(([el]) => childOf(el, 'Track')).map(([, { id }]) => id));
    const bare = tracks.filter(({ id, name }) => !holders.has(id) && !kept.has(id) && !silenced.has(id) && !UNNAMED.test(name)).map(({ name }) => name);
    if (bare.length) lost.push(`${bare.join(', ')}: nothing is on ${bare.length === 1 ? 'it, so it' : 'them, so they'} stayed behind.`);

    return {
        ...(tempoBpm ? { tempoBpm } : {}),
        ...(tempos.changes ? { tempos: tempos.changes } : {}),
        ...(meter ? { timeSignature: [meter.beats, meter.unit] as [number, number] } : {}),
        ...(changes ? { meters: changes } : {}),
        tracks: tracks.filter(({ id }) => kept.has(id)).map((track) => ({ ...track, gainDb: Math.min(TRACK_GAIN_MAX_DB, track.gainDb) })),
        marks,
        sounds,
        paces: bpms,
        lost,
        missing: [...new Set([...layout.outside, ...missing])].map((path) => path.split(/[\\/]/).at(-1)!),
    };
}
