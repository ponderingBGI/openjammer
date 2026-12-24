/**
 * MIDI files let go on the timeline. A file with one part, held over an
 * instrument's lane, is played by that instrument. Any other part gets a track
 * with an instrument of its own, the nearest there is to the one the file asks
 * for, as loud beside the others and as far to a side as the file has it.
 * A song with no clip yet takes the file's tempo and meter; one that has
 * some keeps its own, and the notes follow its beat.
 */

import { gestureOver, songClock, songOpened, useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore } from '../store/historyStore';
import { newTints } from '../components/Arrangement/trackTint';
import { DRUM_KIT, playsProgram, reaching, written } from '../core/recorded';
import { dbFromGain } from './automation';
import { laneTrack, type OpenLane } from './beginSong';
import { emptySong } from './emptySong';
import { readMidiFile, type MidiFile, type MidiPart } from './midiFile';
import { begun } from './strips';
import { barEnd, barStart, inMeterAt, timebase } from './time';
import type { Verb } from './verbs';

/** What a part is played by, and what that is called: a recording that has a sound for its notes, by the octave if need be. */
export function instrumentOf({ drums, program, notes }: Pick<MidiPart, 'drums' | 'program' | 'notes'>): { name: string; voice: string } {
    const choice = drums ? DRUM_KIT : reaching(playsProgram(program), notes.map(({ pitch }) => pitch));
    return { name: choice.name, voice: written(choice) };
}

export const isMidiFile = (file: File): boolean => /^audio\/(x-)?midi?$/.test(file.type) || /\.(midi?|kar|rmi)$/i.test(file.name);

/** Where the files are let go: over the lane of an instrument (`on`), or for tracks of their own under the track `under`, or under them all. */
export interface NotesPlace {
    on?: string | OpenLane;
    under?: string;
}

/**
 * Bring MIDI files into the song at `tick`, all of them one step of undo.
 * Resolves to the clips made and, in words for the player, why a file could
 * not be read.
 */
export async function dropNotes(files: readonly File[], tick: number, place: NotesPlace): Promise<{ clipIds: string[]; problems: string[] }> {
    const opened = songOpened();
    const problems: string[] = [];
    const parts: Array<MidiPart & { name: string }> = [];
    /** What the first file says of them. */
    let said: Pick<MidiFile, 'tempoBpm' | 'tempos' | 'timeSignature' | 'meters'> | undefined;
    for (const file of files) {
        try {
            const read = readMidiFile(new Uint8Array(await file.arrayBuffer()));
            const called = file.name.replace(/\.[^.]+$/, '');
            said ??= read;
            parts.push(...read.parts.map((part) => ({ ...part, name: part.name ?? (read.parts.length === 1 && called ? called : instrumentOf(part).name) })));
        } catch (error) {
            problems.push(`${file.name} could not go into the song: ${error instanceof Error ? error.message : String(error)}`);
        }
    }
    if (!parts.length) return { clipIds: [], problems };
    await gestureOver();
    // Read for a song that is no longer open: they are not put in the one that is.
    if (opened !== songOpened()) return { clipIds: [], problems: [] };

    const store = useArrangementStore.getState();
    const { mintId } = store;
    const label = `Bring in ${files.length === 1 ? files[0]!.name : `${files.length} files`}`;
    const verbs: Verb[] = [];
    let trackIds: string[];
    const alone = parts.length === 1 && place.on !== undefined;
    if (alone) {
        const lane = laneTrack(place.on, mintId);
        trackIds = [lane.trackId];
        verbs.push(...lane.verbs);
    } else {
        // It begins without the empty track of an instrument that plays nothing in it.
        if (!store.arrangement) store.setArrangement({ ...emptySong(), ...songClock(), tracks: [] }, { history: 'keep' });
        const { tracks } = useArrangementStore.getState().arrangement!;
        const under = typeof place.on === 'string' ? place.on : place.under;
        const below = tracks.findIndex((track) => (track.id ?? track.ref) === under) + 1 || tracks.length;
        trackIds = parts.map(() => mintId('track'));
        const tints = newTints(tracks, parts.length);
        verbs.push(...parts.map((part, at): Verb => {
            const id = trackIds[at]!;
            // Together they stay as loud as one alone: sounds that have nothing to do with each other add up by the root of how many they are.
            const gainDb = dbFromGain((part.gain ?? 1) / Math.sqrt(parts.length));
            return { kind: 'addTrack', index: below + at, track: { id, name: part.name, ref: id, color: tints[at], voice: instrumentOf(part).voice, ...(gainDb ? { gainDb } : {}), ...(part.pan ? { pan: part.pan } : {}), clips: [] } };
        }));
    }
    const song = useArrangementStore.getState().arrangement!;
    const begins = !song.tracks.some((track) => track.clips.length);
    const { tempoBpm, tempos, timeSignature, meters } = begins ? said! : {};
    // Several parts in a song with nothing in it are the song: they begin where it does.
    const own = timeSignature && timebase({ ppq: song.ppq, tempoBpm: song.tempoBpm, timeSignature, meters });
    const start = begins && parts.length > 1 ? 0 : own ? Math.round(tick / own.ticksPerBar) * own.ticksPerBar : tick;
    /** The bars of the notes, from where they start. */
    const tb = own ?? inMeterAt(timebase(song), start);
    if (timeSignature) {
        const [beats, unit] = timeSignature;
        verbs.push({ kind: 'setMeters', meters: [{ tick: 0, beats, unit }, ...(meters?.slice(1) ?? []).map((meter) => ({ ...meter, tick: start + meter.tick }))] });
    }
    if (tempoBpm) verbs.push({ kind: 'setTempos', tempos: tempos?.map((point) => ({ ...point, tick: start + point.tick })) ?? [{ tick: 0, bpm: Math.max(10, Math.min(999, tempoBpm)) }] });
    const clipIds = parts.map((part, at) => {
        // From the bar it begins in to the end of its last: a part that waits has no empty clip before it.
        const from = barStart(tb, part.notes[0]!.tick);
        const to = Math.max(barEnd(tb, from + 1), barEnd(tb, part.notes.reduce((end, note) => Math.max(end, note.tick + note.durTick), 0)));
        const sourceId = mintId('src:midi');
        const id = mintId('clip');
        const notes = part.notes.map((note) => ({ ...note, id: mintId('note'), tick: note.tick - from }));
        verbs.push(
            { kind: 'addSource', source: { id: sourceId, kind: 'midi', name: part.name, notes, lengthTick: to - from, ...begun(part.strips, { from, to, at: 0 }) } },
            { kind: 'addClip', trackId: trackIds[at]!, clip: { id, sourceId, startTick: start + from, lengthTick: to - from, ...(alone ? { name: part.name } : {}) } },
        );
        return id;
    });
    useHistoryStore.getState().begin(label, 'arrangement');
    try {
        store.apply(verbs);
    } finally {
        useHistoryStore.getState().commit();
    }
    const there = new Set(useArrangementStore.getState().arrangement?.tracks.flatMap((track) => track.clips.map((clip) => clip.id)));
    return { clipIds: clipIds.filter((id) => there.has(id)), problems };
}
