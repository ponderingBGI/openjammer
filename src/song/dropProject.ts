/**
 * A project of another program let go on the timeline: a DAWproject, as
 * Bitwig Studio, Studio One and Cubase save one (`files/readDawproject.ts`), or
 * a set of Ableton Live, with the folder its sounds are in (`files/readLiveSet.ts`).
 * All of it comes in as one step of undo: a track for each of its own, in the
 * same groups, with their levels, clips, sounds and marks. A track of notes is
 * played by the instrument its name says, and by a piano when it says none.
 *
 * A song with no clip yet becomes the project, from the first bar on, at its
 * tempo, with every change of it. One that has some keeps its own, and gets the
 * project where it was let go: the notes follow the beat there, as do the sounds
 * that did in the project, and the others keep their speed.
 */

import { tunedWav } from '../core/coreSamples';
import { playsNamed, playsOld, reaching, written } from '../core/recorded';
import { useImportReport, type SongReport } from '../components/Dialogs/importReportStore';
import { newTints } from '../components/Arrangement/trackTint';
import { bringSound, gestureOver, songClock, songOpened, useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore } from '../store/historyStore';
import { outputStageRefs } from './automation';
import { dropNotes, isMidiFile, type NotesPlace } from './dropNotes';
import { emptySong } from './emptySong';
import { buildTempoMap, secondsToTick, tickToSeconds } from './tempoMap';
import { folderSet, zipSet } from '../utils/fileSet';
import { isLiveSet, type SetFolder, type SetFolders } from './files/liveFolders';
import { readDawproject, type DawNotes, type DawProject, type DawTrack } from './files/readDawproject';
import { readLiveSet } from './files/readLiveSet';
import type { ArrangementClip, AudioSource, AutomationLane } from './types';
import type { Verb } from './verbs';

/** The most a clip's gain may be in the song (+12 dB). */
const CLIP_GAIN_MAX = 4;

const isProjectFile = (file: File): boolean => /\.dawproject$/i.test(file.name) || isLiveSet(file.name);

/** Whether a file is written music, not a sound: notes, or a whole project. */
export const isMusicFile = (file: File): boolean => isMidiFile(file) || isProjectFile(file);

/** What plays the notes of a track: by its name or that of its instrument there, moved by octaves when its sound does not reach them. */
function voiceOf(track: DawTrack): string | undefined {
    const pitches = track.clips.flatMap(({ plays }) => ('notes' in plays ? plays.notes.notes.map(({ pitch }) => pitch) : []));
    return pitches.length ? written(reaching(playsNamed(track.name) ?? playsOld(track.instrument ?? ''), pitches)) : undefined;
}

/** The sounds of a project as sources of the song, and why some could not be. */
async function soundsOf(project: DawProject): Promise<{ sources: Map<string, AudioSource>; missing: SongReport['missing'] }> {
    const sources = new Map<string, AudioSource>();
    const missing: SongReport['missing'] = [];
    for (const [id, { name, read, tune }] of project.sounds) {
        // One at a time: together they may be more than there is room for.
        const source = await read().then(async (bytes) => {
            const made = tune ? await tunedWav(bytes, name, tune) : { bytes, name };
            return typeof made === 'string' ? made : bringSound({ file: new File([made.bytes as Uint8Array<ArrayBuffer>], made.name) });
        }).catch((error: unknown) => (error instanceof Error ? error.message : String(error)));
        if (typeof source === 'string') missing.push({ name, why: source.startsWith(`${name}: `) ? source.slice(name.length + 2) : source });
        else sources.set(id, project.paces.has(id) ? { ...source, naturalBpm: project.paces.get(id)! } : source);
    }
    return { sources, missing };
}

/** Bring a project into the song at `tick`, its tracks under the track `under`, or under them all. Resolves to the clips made, why it could not come in, and what did not come along. */
async function dropProject(file: File, tick: number, under?: string, folder?: SetFolder): Promise<{ clipIds: string[]; problems: string[]; report?: SongReport }> {
    const opened = songOpened();
    let project: DawProject;
    try {
        const ppq = useArrangementStore.getState().arrangement?.ppq;
        project = isLiveSet(file.name)
            ? await readLiveSet(new Uint8Array(await file.arrayBuffer()), folder?.files ?? folderSet([]), folder?.home, ppq)
            : await readDawproject(await zipSet(file), ppq);
        if (!project.tracks.length) throw new Error(!project.missing.length ? 'there is nothing on its tracks' : isLiveSet(file.name) ? 'its sounds are not with it. Let its whole folder go here' : 'its sounds are not in it');
    } catch (error) {
        return { clipIds: [], problems: [`${file.name} could not go into the song: ${error instanceof Error ? error.message : String(error)}`] };
    }
    const { sources, missing } = await soundsOf(project);
    await gestureOver();
    // Read for a song that is no longer open: it is not put in the one that is.
    if (opened !== songOpened()) return { clipIds: [], problems: [] };

    const store = useArrangementStore.getState();
    const { mintId } = store;
    if (!store.arrangement) store.setArrangement({ ...emptySong(), ...songClock(), tracks: [] }, { history: 'keep' });
    const song = useArrangementStore.getState().arrangement!;
    const begins = !song.tracks.some(({ clips }) => clips.length);
    const from = begins ? 0 : Math.max(0, Math.round(tick));
    const verbs: Verb[] = [];
    const { tempoBpm } = project;
    if (begins) {
        if (tempoBpm) verbs.push({ kind: 'setTempos', tempos: project.tempos ?? [{ tick: 0, bpm: Math.max(10, Math.min(999, tempoBpm)) }] });
        if (project.timeSignature) verbs.push({ kind: 'setMeters', meters: project.meters ?? [{ tick: 0, beats: project.timeSignature[0], unit: project.timeSignature[1] }] });
    }
    /** A sound lasts as long at any tempo, and so another number of beats: those of `ticks` from `at` in the project. */
    const lasts = ((): ((at: number, ticks: number) => number) => {
        if (begins || !tempoBpm) return (_, ticks) => ticks;
        const [here, there] = [buildTempoMap(song), buildTempoMap({ ppq: song.ppq, tempoBpm, tempos: project.tempos })];
        return (at, ticks) => secondsToTick(here, tickToSeconds(here, from + at) + tickToSeconds(there, at + ticks) - tickToSeconds(there, at)) - from - at;
    })();

    const known = new Map(Object.entries(song.sources ?? {}));
    const sourceOf = new Map<DawNotes, string>();
    /** Sounds the song had already, that go at another pace in it. */
    const others = new Set<string>();
    const clipOf = (track: DawTrack, { plays, startTick, lengthTick, round, into, fadeIn, fadeOut, gain, ...look }: DawTrack['clips'][number]): ArrangementClip | undefined => {
        const id = mintId('clip');
        const at = { ...look, id, startTick: from + startTick };
        const level = gain === undefined ? {} : { gain: Math.min(CLIP_GAIN_MAX, gain) };
        if ('notes' in plays) {
            let sourceId = sourceOf.get(plays.notes);
            if (sourceId === undefined) {
                sourceOf.set(plays.notes, sourceId = mintId('src:midi'));
                verbs.push({ kind: 'addSource', source: { id: sourceId, kind: 'midi', name: look.name ?? track.name, notes: plays.notes.notes.map((note) => ({ ...note, id: mintId('note') })), lengthTick: plays.notes.lengthTick } });
            }
            return { ...at, ...level, sourceId, lengthTick, ...(plays.start ? { sourceStart: plays.start } : {}), ...(round ? { round } : {}), ...(into ? { into } : {}) };
        }
        const source = sources.get(plays.sound);
        if (!source) return undefined;
        const has = known.get(source.id);
        if (!has) verbs.push({ kind: 'addSource', source });
        else if (has.kind === 'audio' && has.naturalBpm !== source.naturalBpm) others.add(source.name);
        const { naturalBpm } = (has ?? source) as AudioSource;
        known.set(source.id, has ?? source);
        const long = (ticks: number) => Math.max(1, Math.round(naturalBpm ? ticks : lasts(startTick, ticks)));
        const start = Math.round(plays.start * source.sampleRate);
        return {
            ...at, ...level, sourceId: source.id, lengthTick: long(lengthTick), ...(start ? { sourceStart: start } : {}),
            ...(round ? { round: long(round) } : {}), ...(into ? { into: long(into) } : {}),
            ...(fadeIn ? { fadeIn: { lengthTick: long(fadeIn) } } : {}), ...(fadeOut ? { fadeOut: { lengthTick: long(fadeOut) } } : {}),
        };
    };

    const ids = new Map(project.tracks.map(({ id }) => [id, mintId('track')]));
    const tints = newTints(song.tracks, project.tracks.length);
    const below = song.tracks.findIndex((track) => (track.id ?? track.ref) === under) + 1 || song.tracks.length;
    const clipIds: string[] = [];
    const later: Verb[] = [];
    project.tracks.forEach((track, at) => {
        const id = ids.get(track.id)!;
        const voice = voiceOf(track);
        const into = track.into && ids.get(track.into);
        verbs.push({
            kind: 'addTrack', index: below + at, track: {
                id, ref: id, name: track.name, color: track.color ?? tints[at], clips: [], ...(voice ? { voice } : {}), ...(into ? { into } : {}),
                ...(track.gainDb ? { gainDb: track.gainDb } : {}), ...(track.pan ? { pan: track.pan } : {}), ...(track.mute ? { mute: true } : {}), ...(track.solo ? { solo: true } : {}),
            },
        });
        for (const one of track.clips) {
            const clip = clipOf(track, one);
            if (!clip) continue;
            clipIds.push(clip.id!);
            later.push({ kind: 'addClip', trackId: id, clip });
        }
        const refs = outputStageRefs({ id, ref: id });
        [{ line: track.level, ref: refs.gain }, { line: track.place, ref: refs.pan }].filter(({ line }) => line).forEach(({ line, ref }, index) => {
            const lane: AutomationLane = { id: mintId('lane'), ref, param: 0, points: line!.points.map((point) => ({ ...point, tick: from + point.tick })), ...(line!.steps ? {} : { interp: 'Linear' }) };
            later.push({ kind: 'addAutomationLane', trackId: id, index, lane });
        });
    });
    later.push(...project.marks.map(({ tick: at, name }, index): Verb => ({ kind: 'addLocation', index: (song.locations?.length ?? 0) + index, location: { id: mintId('location'), kind: 'mark', name, startTick: from + at } })));

    useHistoryStore.getState().begin(`Bring in ${file.name}`, 'arrangement');
    try {
        store.apply([...verbs, ...later]);
    } finally {
        useHistoryStore.getState().commit();
    }
    const there = new Set(useArrangementStore.getState().arrangement?.tracks.flatMap(({ clips }) => clips.map(({ id }) => id)));
    const report: SongReport = {
        name: project.name ?? file.name.replace(/\.[^.]+$/, ''),
        tracks: project.tracks.length,
        clips: clipIds.length,
        missing: [...project.missing.map((name) => ({ name, why: isLiveSet(file.name) ? 'Not in the folder' : 'Not in the file' })), ...missing],
        lost: [...[...others].map((name) => `${name} was in the song already and plays at the pace it has there.`), ...project.lost],
    };
    return { clipIds: clipIds.filter((id) => there.has(id)), problems: [], report };
}

/** Bring written music into the song: MIDI files together, as {@link dropNotes} does, and each project with all it has, a set of Live with what lies in its folder. What one left behind is said beside the song. */
export async function dropMusic(files: readonly File[], tick: number, place: NotesPlace, folders?: SetFolders): Promise<{ clipIds: string[]; problems: string[] }> {
    const notes = files.filter((file) => !isProjectFile(file));
    const all = notes.length ? [await dropNotes(notes, tick, place)] : [];
    const reports: SongReport[] = [];
    for (const file of files.filter(isProjectFile)) {
        const { report, ...made } = await dropProject(file, tick, place.under ?? (typeof place.on === 'string' ? place.on : undefined), folders?.get(file));
        all.push(made);
        if (report && report.missing.length + report.lost.length) reports.push(report);
    }
    const sum = (of: 'tracks' | 'clips') => reports.reduce((total, report) => total + report[of], 0);
    if (reports.length) useImportReport.getState().show({ name: reports.map(({ name }) => name).join(', '), tracks: sum('tracks'), clips: sum('clips'), missing: reports.flatMap(({ missing }) => missing), lost: reports.flatMap(({ lost }) => lost) });
    return { clipIds: all.flatMap(({ clipIds }) => clipIds), problems: all.flatMap(({ problems }) => problems) };
}
