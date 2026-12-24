/**
 * Sounds held over the timeline: rows of the library, or files from the
 * computer. While they are held the lanes part and a ghost lies where each
 * will be; let go, the ghosts take their names and stay until the sounds are
 * in the song.
 *
 * Over a track of sound they go on it, one after the other. Anywhere else
 * each gets a track of its own, all from the same place: under the
 * instrument they are held over, or under everything.
 *
 * A MIDI file is the other way round: over an instrument it is for that
 * instrument, and elsewhere its parts get tracks (`song/dropNotes.ts`). How
 * many they are shows once it is let go. So does a project of another program
 * (`song/dropProject.ts`), whose tracks are all its own, and the folder of an
 * Ableton Live project, or a zip of one (`song/files/liveFolders.ts`).
 */

import { useRef, useState, type DragEvent } from 'react';
import { isSoundFile } from '../../core/coreSamples';
import { whenKept } from '../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { holdsSound, newTracks, openLanes } from '../../song/beginSong';
import { hearsOthers } from '../../song/groups';
import { dropMusic, isMusicFile } from '../../song/dropProject';
import { liveSetsIn } from '../../song/files/liveFolders';
import { timebase } from '../../song/time';
import type { Arrangement } from '../../song/types';
import { dropSounds, songTakesSounds, soundName, useArrangementStore, type SoundDrop } from '../../store/arrangementStore';
import { gridAt, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { LANE_HEIGHT } from '../../store/trackLaneViewStore';
import { droppedFiles, droppedFolders, heldSounds, looseFiles } from '../../utils/droppedFiles';
import { filesToCanvas } from '../Canvas/filesToCanvas';

/** Where sounds are held, or on their way to: on a track of sound, or on tracks to be made under one (`under`, or under them all). */
interface Held {
    tick: number;
    on?: string;
    under?: string;
    /** How many tracks they make. */
    lanes: number;
    /** They are notes, not sounds. */
    notes?: boolean;
}
interface Arrival extends Held {
    id: number;
    names: string[];
}

/** One ghost as it is drawn. */
export interface SoundGhost {
    key: string;
    tick: number;
    top: number;
    height: number;
    /** Known once it is let go. */
    name?: string;
    notes?: boolean;
}

/** Whether what is dragged may be a sound. A file says what it is only by its type, and some have none. */
export function carriesSound({ dataTransfer }: DragEvent): boolean {
    if (!songTakesSounds()) return false;
    if (dataTransfer.types.includes(BLOB_DRAG_TYPE) || heldSounds(dataTransfer).length) return true;
    if (!dataTransfer.types.includes('Files')) return false;
    const files = [...dataTransfer.items ?? []].filter((item) => item.kind === 'file');
    return !files.length || files.some(({ type }) => !type || /^(audio|video)\/|^application\/(ogg|octet-stream|zip|x-zip-compressed)/.test(type));
}

/** The sounds let go: a row of the library, or files. */
export function soundsIn({ dataTransfer }: DragEvent): SoundDrop[] {
    const blob = dataTransfer.getData(BLOB_DRAG_TYPE);
    return blob ? [{ blob }] : [...dataTransfer.files].filter(isSoundFile).map((file) => ({ file }));
}

/** Whether all that is held says it is MIDI. A browser may know no type for one, and shows it as a sound until it is let go. */
function carriesNotes({ dataTransfer }: DragEvent): boolean {
    const files = [...dataTransfer.items ?? []].filter((item) => item.kind === 'file');
    return files.length > 0 && files.every(({ type }) => /^audio\/(x-)?midi?$/.test(type));
}

/** Whether a lane is a track of the song: one drawn on an empty timeline is not yet. */
const inSong = (id: string | undefined): boolean => Boolean(useArrangementStore.getState().arrangement?.tracks.some((track) => (track.id ?? track.ref) === id));

/** Where to look for what the pointer is over: the lanes' tops in the song (`offsets`, one past the last), and where the field begins. */
interface Field {
    arrangement: Arrangement;
    offsets: readonly number[];
    pxPerTick: number;
    headerWidth: number;
    ruler: number;
}

export function useSoundDrop({ arrangement, offsets, pxPerTick, headerWidth, ruler }: Field) {
    const [held, setHeld] = useState<Held | null>(null);
    const [arrivals, setArrivals] = useState<Arrival[]>([]);
    /** The lanes go apart and together under the hand; when a sound comes in, its track takes the room there is. */
    const [parting, setParting] = useState(true);
    const nextId = useRef(0);

    const ids = arrangement.tracks.map((track) => track.id ?? track.ref);
    const places: Array<Held & Partial<Arrival>> = held ? [...arrivals, held] : arrivals;
    /** The room above each track, and under them all, for the tracks to be. */
    const gaps = offsets.map(() => 0);
    const ghosts: SoundGhost[] = [];
    const rowOf = (place: Held) => (place.under === undefined ? ids.length : ids.indexOf(place.under) + 1 || ids.length);
    for (const place of places) if (place.on === undefined) gaps[rowOf(place)]! += place.lanes * LANE_HEIGHT;
    /** Where the room above a track begins, and where the track itself does. */
    const above = (row: number) => offsets[row]! + gaps.slice(0, row).reduce((sum, gap) => sum + gap, 0);
    const topOf = (row: number) => above(row) + gaps[row]!;
    const taken = offsets.map(() => 0);
    for (const place of places) {
        const key = place.id === undefined ? 'held' : `arrival-${place.id}`;
        if (place.on !== undefined) {
            const row = ids.indexOf(place.on);
            if (row < 0) continue;
            const more = (place.names?.length ?? 1) - 1;
            ghosts.push({ key, tick: place.tick, notes: place.notes, top: topOf(row), height: offsets[row + 1]! - offsets[row]!, name: place.names && `${place.names[0]}${more ? ` +${more}` : ''}` });
            continue;
        }
        const row = rowOf(place);
        for (let lane = 0; lane < place.lanes; lane++) {
            ghosts.push({ key: `${key}-${lane}`, tick: place.tick, notes: place.notes, top: above(row) + taken[row]!, height: LANE_HEIGHT, name: place.names?.[lane] });
            taken[row]! += LANE_HEIGHT;
        }
    }

    const placeAt = (event: DragEvent<HTMLElement>, lanes: number, notes = carriesNotes(event)): Held => {
        const box = event.currentTarget.getBoundingClientRect();
        const x = event.clientX - box.left + event.currentTarget.scrollLeft - headerWidth;
        const y = event.clientY - box.top + event.currentTarget.scrollTop - ruler;
        const context = useEditingContextStore.getState();
        const tb = timebase(arrangement);
        const tick = Math.max(0, Math.round(snapTimeline({
            // Notes begin on a bar line, as their clips do, unless another grid was chosen.
            rawTick: x / pxPerTick, ...gridAt(tb, notes && context.gridUnit === 'adaptive' ? 'bar' : context.gridUnit, x / pxPerTick, pxPerTick),
            anchorTicks: [], pxPerTick, mode: context.snapMode, invert: event.ctrlKey || event.metaKey, target: 'grid',
        }).tick));
        // The room made under a track is still that track's: the lanes hold still while the hand is in it.
        const row = ids.findIndex((id, at) => y < (held?.under === id ? topOf : above)(at + 1));
        const track = arrangement.tracks[row];
        if (!track) return { tick, lanes, notes };
        // The empty lane of a song not begun takes one sound; more of them begin it with a track each.
        const takes = !hearsOthers(arrangement.tracks, ids[row]!) && holdsSound(arrangement, track) !== notes && (lanes === 1 || (!notes && inSong(ids[row])));
        return takes ? { tick, on: ids[row], lanes: 0, notes } : { tick, under: ids[row], lanes, notes };
    };

    const letGo = () => {
        setHeld(null);
        useEditingContextStore.getState().setSnapIndicatorTick(null);
    };

    /** What came in is chosen, and what could not says why. */
    const told = ({ clipIds, problems }: { clipIds: string[]; problems: string[] }) => {
        if (problems.length) useArrangementStore.setState({ transportError: problems.join('; ') });
        if (clipIds.length) useEditingContextStore.getState().setSelection('arrangement', { clipIds });
    };

    const hands = {
        onDragOver(event: DragEvent<HTMLElement>) {
            if (event.defaultPrevented || !carriesSound(event)) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            const files = [...event.dataTransfer.items ?? []].filter((item) => item.kind === 'file').length;
            const next = placeAt(event, Math.max(1, files, heldSounds(event.dataTransfer).length));
            useEditingContextStore.getState().setSnapIndicatorTick(next.tick);
            if (held && held.tick === next.tick && held.on === next.on && held.under === next.under && held.lanes === next.lanes) return;
            setParting(true);
            setHeld(next);
        },
        onDragLeave(event: DragEvent<HTMLElement>) {
            if (held && !event.currentTarget.contains(event.relatedTarget as Node | null)) letGo();
        },
        onDrop(event: DragEvent<HTMLElement>) {
            if (event.defaultPrevented || !carriesSound(event)) return;
            event.preventDefault();
            const blob = event.dataTransfer.getData(BLOB_DRAG_TYPE);
            const whole = blob ? [] : droppedFolders(event.dataTransfer);
            const zips = blob ? [] : looseFiles(event.dataTransfer).filter(({ path }) => /\.zip$/i.test(path));
            const files = looseFiles(event.dataTransfer).map(({ file }) => file).filter((file) => !zips.some((zip) => zip.file === file));
            const notes = blob ? [] : files.filter(isMusicFile);
            const shelf = heldSounds(event.dataTransfer);
            const sounds = soundsIn(event);
            letGo();
            if (!blob && sounds.length + notes.length < files.length) filesToCanvas(files.filter((file) => !isSoundFile(file) && !isMusicFile(file)));
            if (whole.length || zips.length) {
                const { tick, on, under = on } = placeAt(event, 1, true);
                void Promise.all(whole.map((folder) => folder.files())).then((inside) => liveSetsIn([...zips, ...inside.flat()])).then(({ sets, folders, rest }) => {
                    if (rest.length) filesToCanvas(rest);
                    if (sets.length) void dropMusic(sets, tick, inSong(under) ? { under } : {}, folders).then(told);
                });
            }
            if (notes.length) {
                const { tick, on, under } = placeAt(event, notes.length, true);
                // The lane of an instrument that is in no track yet.
                const lane = on !== undefined && !inSong(on) ? openLanes()[0] : on;
                setParting(false);
                void dropMusic(notes, tick, { ...(lane ? { on: lane } : {}), ...(under ? { under } : {}) }).then(told);
            }
            if (!sounds.length && !shelf.length) return;
            const place = placeAt(event, sounds.length || shelf.length, false);
            const id = nextId.current++;
            // What a row of the library is called comes with it.
            const names = shelf.length ? shelf.map(({ name }) => name) : sounds.map((sound) => ('blob' in sound ? soundName({ blob, name: blob.split(':').slice(2).join(':') }) : soundName(sound)).replace(/\.[^.]+$/, ''));
            setParting(false);
            setArrivals((all) => [...all, { ...place, id, names }]);
            const gone = () => setArrivals((all) => all.filter((arrival) => arrival.id !== id));
            const drop = (sounds: SoundDrop[]) => void dropSounds(inSong(place.on) ? place.on! : ((called) => newTracks(called, useArrangementStore.getState().mintId, place)), place.tick, sounds).then(({ clipIds, problems }) => {
                gone();
                told({ clipIds, problems });
            });
            // One that is still being kept lands when it is.
            if (blob) whenKept(blob, (kept) => drop([{ blob: kept }]), gone);
            else if (shelf.length) void droppedFiles(event.dataTransfer).then((files) => drop(files.map(({ file }) => ({ file }))));
            else drop(sounds);
        },
    };

    return { hands, ghosts, gaps, parting, topOf, on: held?.on };
}
