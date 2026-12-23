/**
 * MIDI files let go on the canvas: they go into the song (`song/dropNotes.ts`)
 * from the bar the playhead is in, and the timeline comes up with what came in
 * chosen. Let go on the card of an instrument, one part is played by that one.
 */

import { openLanes, type OpenLane } from '../song/beginSong';
import { dropNotes } from '../song/dropNotes';
import { emptySong } from '../song/emptySong';
import { timebase } from '../song/time';
import { useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useUiViewStore } from '../store/uiViewStore';

/** The add-ons' word for files that go into the song. */
export const OPENS_SONG = 'song';

/** The lane that plays a card: a track's, or the one an instrument has before its first take. */
function laneAt(card: string | undefined): string | OpenLane | undefined {
    if (card === undefined) return undefined;
    const track = useArrangementStore.getState().arrangement?.tracks.find(({ ref, also }) => ref === card || also?.includes(card));
    return track ? track.id ?? track.ref : openLanes().find(({ keys, instrument, also }) => [keys, instrument, ...also].includes(card));
}

/** Bring them in. Resolves to the files that were not taken, with why. */
export async function dropInSong(files: readonly File[], card?: string): Promise<Array<{ file: File; why: string }>> {
    const { arrangement, currentTick } = useArrangementStore.getState();
    const { ticksPerBar } = timebase(arrangement ?? emptySong());
    const on = laneAt(card);
    const { clipIds, problems } = await dropNotes(files, Math.floor(currentTick() / ticksPerBar) * ticksPerBar, on ? { on } : {});
    if (clipIds.length) {
        useUiViewStore.getState().setDockOpen(true);
        useEditingContextStore.getState().setSelection('arrangement', { clipIds });
    }
    return problems.flatMap((problem) => {
        const file = files.find(({ name }) => problem.startsWith(`${name} `));
        return file ? [{ file, why: problem.slice(file.name.length + 1) }] : [];
    });
}
