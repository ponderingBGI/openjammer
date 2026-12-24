/**
 * MIDI files, and projects of other programs, let go on the canvas: they go
 * into the song (`song/dropNotes.ts`, `song/dropProject.ts`) from the bar the
 * playhead is in, and the timeline comes up with what came in chosen. Let go on
 * the card of an instrument, one part is played by that one.
 */

import { openLanes, sounding, type OpenLane } from '../song/beginSong';
import { dropMusic } from '../song/dropProject';
import { emptySong } from '../song/emptySong';
import type { SetFolders } from '../song/files/liveFolders';
import { barStart, timebase } from '../song/time';
import { useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useGraphStore } from '../store/graphStore';
import { useUiViewStore } from '../store/uiViewStore';

/** The add-ons' word for files that go into the song. */
export const OPENS_SONG = 'song';

/** The lane that plays a card: a track's, or the one an instrument has before its first take. */
function laneAt(card: string | undefined): string | OpenLane | undefined {
    if (card === undefined) return undefined;
    const node = useGraphStore.getState().nodes.get(card);
    // On what changes the notes of an instrument, such as its chords, it is for that instrument.
    const heard = node ? sounding(node, useGraphStore.getState()).id : card;
    const track = useArrangementStore.getState().arrangement?.tracks.find(({ ref, also }) => ref === heard || also?.includes(heard));
    return track ? track.id ?? track.ref : openLanes().find(({ keys, instrument, also }) => card === keys || [instrument, ...also].includes(heard));
}

/** Bring them in. Resolves to the files that were not taken, with why. */
export async function dropInSong(files: readonly File[], card?: string, folders?: SetFolders): Promise<Array<{ file: File; why: string }>> {
    const { arrangement, currentTick } = useArrangementStore.getState();
    const on = laneAt(card);
    const { clipIds, problems } = await dropMusic(files, barStart(timebase(arrangement ?? emptySong()), currentTick()), on ? { on } : {}, folders);
    if (clipIds.length) {
        useUiViewStore.getState().setDockOpen(true);
        useEditingContextStore.getState().setSelection('arrangement', { clipIds });
    }
    // What a project that did come in left behind is said beside it, on the timeline.
    const left = problems.filter((problem) => files.some(({ name }) => problem.startsWith(`${name}: `)));
    if (left.length) useArrangementStore.setState({ transportError: left.join(' ') });
    return problems.flatMap((problem) => {
        const file = files.find(({ name }) => problem.startsWith(`${name} `));
        return file ? [{ file, why: problem.slice(file.name.length + 1) }] : [];
    });
}
