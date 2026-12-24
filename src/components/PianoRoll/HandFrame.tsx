/**
 * What is chosen, taken as one: a frame round the notes with two grips. The one
 * at its end draws the notes apart or together in time. The one at its lower
 * corner strums the chords in it: to the right the lowest note comes first, to
 * the left the highest.
 */

import type { PointerEvent as ReactPointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { spreadOf, stretchNotes, strumNotes, struckTogether, type HeldNote } from '../../song/ops';
import type { Arrangement, ArrangementClip } from '../../song/types';
import { useEditingContextStore } from '../../store/editingContextStore';
import { dragEdit } from './dragEdit';

/** Room between the notes and the frame. */
const ROOM = 5;

export function HandFrame({ arrangement, clip, notes, ppq, pxPerTick, thick, snap, drums }: {
    arrangement: Arrangement;
    clip: ArrangementClip;
    /** The chosen notes, where they are the first time they are heard, in ticks of the song and pixels of the field. */
    notes: readonly { note: HeldNote; tick: number; endTick: number; top: number }[];
    ppq: number;
    pxPerTick: number;
    thick: number;
    snap: (tick: number, without: ReadonlySet<string> | null, invert: boolean) => number;
    drums: boolean;
}) {
    const from = Math.min(...notes.map((item) => item.tick));
    const to = Math.max(...notes.map((item) => item.endTick));
    const top = Math.min(...notes.map((item) => item.top));
    const bottom = Math.max(...notes.map((item) => item.top)) + thick;
    const ids = notes.map((item) => item.note.id);
    const chord = drums ? undefined : struckTogether(notes.map((item) => item.note), ppq).find((held) => held.length > 1);
    const free = (event: { ctrlKey: boolean; metaKey: boolean }) => event.ctrlKey || event.metaKey;

    const pull = (event: ReactPointerEvent, label: string, edit: (moved: number, invert: boolean) => ReturnType<typeof stretchNotes>) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        const { clientX } = event;
        dragEdit(event, {
            label,
            edit: (now) => edit((now.clientX - clientX) / pxPerTick, free(now)).verbs,
            end: () => useEditingContextStore.getState().setSnapIndicatorTick(null),
        });
    };
    return (
        <div className="piano-roll__hand" style={{ left: (from - clip.startTick) * pxPerTick - ROOM, width: (to - from) * pxPerTick + 2 * ROOM, top: top - ROOM, height: bottom - top + 2 * ROOM }}>
            <Hint {...HINTS.notesStretch} describe={false}>
                <i data-grip="stretch" onPointerDown={(event) => {
                    const all = new Set(ids);
                    pull(event, 'Stretch notes', (moved, invert) => stretchNotes(arrangement, ids, Math.max(ppq / 32, snap(to + moved, all, invert) - from) / (to - from)));
                }} />
            </Hint>
            {chord && <Hint {...HINTS.notesStrum} describe={false}>
                <i data-grip="strum" onPointerDown={(event) => {
                    const spread = spreadOf(chord);
                    const most = Math.min(...chord.map((note) => note.tick + note.durTick)) - Math.min(...chord.map((note) => note.tick));
                    pull(event, 'Strum chords', (moved) => strumNotes(arrangement, ids, Math.max(-most, Math.min(most, Math.round(spread + moved)))));
                }} />
            </Hint>}
        </div>
    );
}
