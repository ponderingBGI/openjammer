/**
 * Sounds dropped on the timeline: rows of the library, or files from the
 * computer. They go into the song as clips where they land, on the grid,
 * several of them one after the other, and each is one step of undo.
 */

import type { DragEvent } from 'react';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import type { Arrangement } from '../../song/types';
import { timebase } from '../../song/time';
import { dropSoundOnTrack, songTakesSounds, useArrangementStore, type SoundTrack } from '../../store/arrangementStore';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';

export const carriesSound = (event: DragEvent): boolean =>
    songTakesSounds() && (event.dataTransfer.types.includes(BLOB_DRAG_TYPE) || event.dataTransfer.types.includes('Files'));

/** Take the sounds let go at `x` pixels from the start of the song. */
export function dropSounds(event: DragEvent, x: number, on: SoundTrack, arrangement: Arrangement, pxPerTick: number): void {
    event.preventDefault();
    const context = useEditingContextStore.getState();
    const tb = timebase(arrangement);
    const at = Math.max(0, Math.round(snapTimeline({ rawTick: x / pxPerTick, gridUnitTicks: gridTicks(context.gridUnit, tb.ticksPerBeat, tb.ticksPerBar, pxPerTick), anchorTicks: [], pxPerTick, mode: context.snapMode, invert: event.ctrlKey || event.metaKey, target: 'grid' }).tick));
    const blob = event.dataTransfer.getData(BLOB_DRAG_TYPE);
    const drops: Array<{ blob: string } | { file: File }> = blob ? [{ blob }] : [...event.dataTransfer.files].map((file) => ({ file }));
    void (async () => {
        let track = on;
        let tick = at;
        const made: string[] = [];
        for (const what of drops) {
            const result = await dropSoundOnTrack(track, tick, what);
            if (result === null) continue;
            if (typeof result === 'string') {
                useArrangementStore.setState({ transportError: result });
                continue;
            }
            made.push(result.clipId);
            // The first one makes the track there was not, and the others follow it there.
            track = result.trackId;
            tick = result.endTick;
        }
        if (made.length) useEditingContextStore.getState().setSelection('arrangement', { clipIds: made });
    })();
}
