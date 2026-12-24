/**
 * The song as a DAWproject, the open format Bitwig Studio, Studio One and
 * Cubase open as a project of their own (https://github.com/bitwig/dawproject,
 * version 1.0): its tempos and meters, its tracks and groups with their levels, its clips
 * with their loops and fades, its notes, its sounds and its marks.
 *
 * Another program has none of the instruments and effects on the canvas. A
 * track that comes with a `stem`, its sound as it is heard here, is that sound
 * there, and what it was made of lies silent on a track under it, to go on with.
 *
 * `readDawproject.ts` reads one, ours or another program's.
 */

import { groupsOf, isAlone } from '../groups';
import { outputStageRefs, gainFromDb } from '../automation';
import { swellAt } from '../envelope';
import { partOf, roundsOf } from '../rounds';
import { buildTempoMap, secondsToTick, tickToSeconds } from '../tempoMap';
import { timebase } from '../time';
import type { Arrangement, ArrangementClip, ArrangementTrack, AudioSource, AutomationLane, MidiSource } from '../types';
import { clipsAsHeard, velocityWith } from './asHeard';
import { gainsOf, swellsOf } from './level';

/** A track's sound as it is heard before the master, with its effects, its level and place, and those of every group it is in, from the first bar on. */
export interface Stem<T> {
    /** The WAV file. */
    file: T;
    frames: number;
    sampleRate: number;
    channels: number;
}

/** What goes into the file beside the song. `T` is what a sound is at hand as: its bytes, or where it lies. */
export interface SongFiles<T> {
    /** The WAV file of each sound the song plays, by the id of its source. */
    sounds: ReadonlyMap<string, T>;
    /** The sound of a track, by the track's id. */
    stems?: ReadonlyMap<string, Stem<T>>;
    /** The version of Openjammer that writes it. */
    version: string;
}

/** One file in it: the words of one, or a sound as it was given. A DAWproject is a zip of them. */
export type Packed<T> = { path: string; words: string } | { path: string; sound: T };

type Said = string | number | boolean | undefined;

const SPELLED: Readonly<Record<string, string>> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\n': ' ', '\t': ' ' };
const escaped = (words: string): string => words.replace(/[&<>"\n\t]/g, (sign) => SPELLED[sign]!).replace(/\p{Cc}/gu, '');
/** A number as XML has it: never `1e-7`, and no longer than it says something. */
const plain = (value: number): string => String(Number(value.toFixed(9)));

/** One element: what is undefined is left out, of its attributes as of what is in it. */
function tag(name: string, attributes: Readonly<Record<string, Said>>, ...inside: Array<string | undefined>): string {
    const words = Object.entries(attributes).flatMap(([key, value]) => (value === undefined ? [] : [` ${key}="${typeof value === 'number' ? plain(value) : escaped(String(value))}"`])).join('');
    const within = inside.filter((one) => one !== undefined).join('');
    return within ? `<${name}${words}>${within}</${name}>` : `<${name}${words}/>`;
}

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/** Names for the files in it, no two the same: a name of ours may hold what no file's may. */
function fileNames(): (name: string) => string {
    const taken = new Set<string>();
    return (name) => {
        const clean = name.replace(/\.wav$/i, '').replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').trim().replace(/^\.+/, '') || 'Sound';
        let free = clean;
        for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${clean} ${n}`;
        taken.add(free.toLowerCase());
        return `audio/${free}.wav`;
    };
}

/** The song as a DAWproject: what is in it, by its path there. */
export function writeDawproject<T>(song: Arrangement, { sounds, stems, version }: SongFiles<T>): Packed<T>[] {
    const { ppq } = timebase(song);
    const beats = (ticks: number) => ticks / ppq;
    const map = buildTempoMap(song);
    const seconds = (from: number, to: number) => tickToSeconds(map, to) - tickToSeconds(map, from);
    const [numerator, denominator] = song.timeSignature ?? [4, 4];

    const files: Packed<T>[] = [];
    const nameFile = fileNames();
    const paths = new Map<string, string>();
    const keep = (key: string, name: string, sound: T): string => {
        let path = paths.get(key);
        if (path === undefined) {
            paths.set(key, path = nameFile(name));
            files.push({ path, sound });
        }
        return path;
    };

    let ids = 0;
    const newId = () => `id${ids++}`;
    const audio = (path: string, sound: Pick<Stem<T>, 'frames' | 'sampleRate' | 'channels'>) =>
        tag('Audio', { duration: sound.frames / sound.sampleRate, sampleRate: sound.sampleRate, channels: sound.channels, id: newId() }, tag('File', { path }));

    /** What a clip and its rounds say of time, in the unit its content counts in: `unit` of the way from one tick of the song to another. */
    const windowOf = (clip: ArrangementClip, start: number, unit: (from: number, to: number) => number) => {
        const { startTick: at, into = 0, round } = clip;
        const loop = round ? { loopStart: start, loopEnd: start + unit(at, at + round) } : {};
        return { time: beats(at), duration: beats(clip.lengthTick), playStart: start + unit(at - into, at), ...loop };
    };
    const beatsBetween = (from: number, to: number) => beats(to - from);

    /** A loop as a clip for each round, where one round is not like the next: a line of gain goes on over all of them, and a sound at its own speed is longer or shorter in beats at another tempo. */
    const evenRounds = (clip: ArrangementClip): ArrangementClip[] => {
        const source = song.sources?.[clip.sourceId];
        const ownSpeed = source?.kind === 'audio' && !source.naturalBpm;
        return clip.round && (clip.envelope || (song.tempos && ownSpeed)) ? roundsOf(clip).map(({ from, to }) => partOf(song, clip, from, to)) : [clip];
    };

    /** What says that a clip is not heard, for one that is not. */
    const silent = (clip: ArrangementClip) => (clip.mute || clip.gain === 0 ? false : undefined);

    const soundClip = (clip: ArrangementClip, source: AudioSource, sound: T, name: string): string => {
        const file = audio(keep(source.id, source.name, sound), source);
        const { naturalBpm: bpm, sampleRate, frames } = source;
        // At its own speed whatever the tempo its content is in seconds, and in its own beats where it follows the song's.
        const unit = bpm ? beatsBetween : seconds;
        const perSecond = bpm ? bpm / 60 : 1;
        const window = windowOf(clip, ((clip.sourceStart ?? 0) / sampleRate) * perSecond, unit);
        const timeline = bpm ? tag('Warps', { timeUnit: 'beats', contentTimeUnit: 'seconds', id: newId() }, file,
            tag('Warp', { time: 0, contentTime: 0 }), tag('Warp', { time: (frames / sampleRate) * perSecond, contentTime: frames / sampleRate })) : file;
        const fades = clip.fadeIn || clip.fadeOut ? { fadeTimeUnit: 'beats', fadeInTime: beats(clip.fadeIn?.lengthTick ?? 0), fadeOutTime: beats(clip.fadeOut?.lengthTick ?? 0) } : {};
        const { gain = 1, envelope, startTick } = clip;
        const level = envelope?.length
            ? swellsOf(envelope.map((point) => ({ ...point, gain: gain * point.gain }))).map(({ tick, value }) => tag('RealPoint', { time: window.playStart + unit(startTick, startTick + tick), value, interpolation: 'linear' }))
            : gain === 1 ? [] : [tag('RealPoint', { time: 0, value: gain, interpolation: 'hold' })];
        const content = level.length ? tag('Lanes', { id: newId() }, timeline, tag('Points', { unit: 'linear', id: newId() }, tag('Target', { expression: 'gain' }), ...level)) : timeline;
        return tag('Clip', { ...window, contentTimeUnit: bpm ? 'beats' : 'seconds', ...fades, enable: silent(clip), name }, content);
    };

    const noteClip = (clip: ArrangementClip, source: MidiSource, name: string): string => {
        const from = clip.sourceStart ?? 0;
        const to = from + (clip.round ?? clip.lengthTick);
        const notes = source.notes.filter(({ tick, durTick }) => tick < to && tick + durTick > from).map((note) => {
            const vel = velocityWith(note.vel, (clip.gain ?? 1) * swellAt(clip.envelope, note.tick - from)) / 127;
            return tag('Note', { time: beats(note.tick), duration: beats(note.durTick), channel: 0, key: note.pitch, vel, rel: vel });
        });
        return tag('Clip', { ...windowOf(clip, beats(from), beatsBetween), contentTimeUnit: 'beats', enable: silent(clip), name }, tag('Notes', { id: newId() }, ...notes));
    };

    const partsOf = (track: ArrangementTrack): string[] => clipsAsHeard(song, track).flatMap(evenRounds).flatMap((clip) => {
        const source = song.sources?.[clip.sourceId];
        const name = clip.name ?? source?.name ?? track.name ?? '';
        if (source?.kind === 'midi') return [noteClip(clip, source, name)];
        const sound = source && sounds.get(source.id);
        return source && sound !== undefined ? [soundClip(clip, source, sound, name)] : [];
    });

    const lanes: string[] = [];
    const laneOf = (trackId: string, ...inside: string[]) => lanes.push(tag('Lanes', { track: trackId, id: newId() }, ...inside));
    const clipsOf = (parts: readonly string[]) => tag('Clips', { id: newId() }, ...parts);

    /** A line that moves the level or the place of a track, on the parameter `on`. */
    const line = (track: ArrangementTrack, lane: AutomationLane, on: { volume: string; pan: string }): string[] => {
        const refs = outputStageRefs(track);
        const level = lane.ref === refs.gain;
        if (lane.state === 'Off' || !lane.points.length || (!level && lane.ref !== refs.pan)) return [];
        const steps = lane.interp !== 'Linear';
        const points = level ? gainsOf(lane.points, steps) : lane.points.map(({ tick, value }) => ({ tick, value: (value + 1) / 2 }));
        return [tag('Points', { unit: level ? 'linear' : 'normalized', id: newId() }, tag('Target', { parameter: level ? on.volume : on.pan }),
            ...points.map(({ tick, value }) => tag('RealPoint', { time: beats(tick), value, interpolation: steps ? 'hold' : 'linear' })))];
    };

    const strip = (at: { id: string; volume: string; pan: string }, role: 'regular' | 'submix' | 'master', destination: string | undefined, level: { gain?: number; pan?: number; mute?: boolean; solo?: boolean }) =>
        tag('Channel', { audioChannels: 2, destination, role, solo: level.solo ?? false, id: at.id },
            tag('Mute', { value: level.mute ?? false, id: newId(), name: 'Mute' }),
            tag('Pan', { min: 0, max: 1, unit: 'normalized', value: ((level.pan ?? 0) + 1) / 2, id: at.pan, name: 'Pan' }),
            tag('Volume', { min: 0, max: 4, unit: 'linear', value: level.gain ?? 1, id: at.volume, name: 'Volume' }));
    const channel = () => ({ id: newId(), volume: newId(), pan: newId() });

    const master = channel();
    // A finished song to compare with is no part of this one, and an effect the tracks share is no track there: the sound of each has what it sent to it.
    const inside = (group: string | undefined) => song.tracks.filter((track) => !isAlone(song.tracks, idOf(track)) && groupsOf(song.tracks, idOf(track))[0] === group);

    const trackOf = (track: ArrangementTrack, destination: string): string[] => {
        const members = inside(idOf(track));
        const at = channel();
        const id = newId();
        const look = { loaded: true, name: track.name ?? 'Track', color: track.color && /^#[0-9a-f]{6}$/i.test(track.color) ? track.color : undefined };
        const level = { gain: gainFromDb(track.gainDb ?? 0), pan: track.pan, mute: track.mute, solo: track.solo };
        const lines = (track.automation ?? []).flatMap((lane) => line(track, lane, at));
        if (members.length) {
            // The sounds of its tracks went through it already: beside them it stands where a fader does before it is touched.
            laneOf(id, clipsOf([]), ...(stems ? [] : lines));
            // A group has no clips of its own in other programs: they are on one more track in it.
            const own: ArrangementTrack[] = track.clips.length ? [{ id: `${idOf(track)}.own`, ref: track.ref, name: track.name, color: track.color, clips: track.clips }] : [];
            return [tag('Track', { contentType: 'tracks', ...look, id }, strip(at, 'submix', destination, stems ? { mute: track.mute, solo: track.solo } : level), ...[...own, ...members].flatMap((member) => trackOf(member, at.id)))];
        }
        const parts = partsOf(track);
        const kinds = new Set(track.clips.map(({ sourceId }) => song.sources?.[sourceId]?.kind));
        const contentType = [...(kinds.has('audio') ? ['audio'] : []), ...(kinds.has('midi') || !kinds.size ? ['notes'] : [])].join(' ');
        const stem = stems?.get(idOf(track));
        if (!stem) {
            laneOf(id, clipsOf(parts), ...lines);
            return [tag('Track', { contentType, ...look, id }, strip(at, 'regular', destination, level))];
        }
        // Its level is in the sound already: the track that plays it stands where a fader does before it is touched.
        const sound = tag('Clip', { time: 0, duration: beats(secondsToTick(map, stem.frames / stem.sampleRate)), playStart: 0, contentTimeUnit: 'seconds', name: look.name }, audio(keep(`stem ${idOf(track)}`, look.name, stem.file), stem));
        laneOf(id, clipsOf([sound]));
        const heard = tag('Track', { contentType: 'audio', ...look, id }, strip(at, 'regular', destination, { mute: track.mute, solo: track.solo }));
        if (!parts.length) return [heard];
        const under = { at: channel(), id: newId() };
        laneOf(under.id, clipsOf(parts));
        return [heard, tag('Track', { contentType, ...look, name: `${look.name} (${kinds.has('midi') ? 'notes' : 'clips'})`, id: under.id }, strip(under.at, 'regular', destination, { ...level, mute: true, solo: false }))];
    };

    const tracks = inside(undefined).flatMap((track) => trackOf(track, master.id));
    const marks = (song.locations ?? []).filter(({ kind }) => kind === 'mark' || kind === 'section');
    const [tempo, meter] = [newId(), newId()];
    const project = tag('Project', { version: '1.0' },
        tag('Application', { name: 'OpenJammer', version }),
        tag('Transport', {},
            tag('Tempo', { min: 10, max: 999, unit: 'bpm', value: song.tempoBpm, id: tempo, name: 'Tempo' }),
            tag('TimeSignature', { numerator, denominator, id: meter })),
        tag('Structure', {}, ...tracks, tag('Track', { contentType: 'audio notes', loaded: true, name: 'Master', id: newId() }, strip(master, 'master', undefined, {}))),
        tag('Arrangement', { id: newId() },
            tag('Lanes', { timeUnit: 'beats', id: newId() }, ...lanes),
            marks.length ? tag('Markers', { timeUnit: 'beats', id: newId() }, ...marks.map(({ name, startTick }) => tag('Marker', { time: beats(startTick), name }))) : undefined,
            song.tempos && tag('TempoAutomation', { timeUnit: 'beats', unit: 'bpm', id: newId() }, tag('Target', { parameter: tempo }),
                ...song.tempos.map(({ tick, bpm, glide }) => tag('RealPoint', { time: beats(tick), value: bpm, interpolation: glide ? 'linear' : 'hold' }))),
            song.meters && tag('TimeSignatureAutomation', { timeUnit: 'beats', id: newId() }, tag('Target', { parameter: meter }),
                ...song.meters.map(({ tick, beats: upper, unit }) => tag('TimeSignaturePoint', { time: beats(tick), numerator: upper, denominator: unit })))),
        tag('Scenes', {}));

    const xml = (root: string) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${root}\n`;
    return [
        { path: 'metadata.xml', words: xml(tag('MetaData', {}, tag('Title', {}, escaped(song.name)))) },
        { path: 'project.xml', words: xml(project) },
        ...files,
    ];
}
