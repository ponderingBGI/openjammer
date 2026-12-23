/** How hard each note was played: a stem under each, drawn up or down. Alt and a drag across them makes a ramp. */

import { useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { setVelocity } from '../../song/ops';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { dragEdit } from './dragEdit';

interface StripNote {
    /** This time it is heard: a note of a loop has a stem each time. */
    key: string;
    id: string;
    left: number;
    velocity: number;
}

export function VelocityStrip({ notes, selected, height }: { notes: readonly StripNote[]; selected: ReadonlySet<string>; height: number }) {
    const ref = useRef<HTMLDivElement>(null);
    const velocityAt = (clientY: number) => {
        const box = ref.current!.getBoundingClientRect();
        return Math.max(1, Math.min(127, Math.round((box.bottom - clientY) / Math.max(1, box.height) * 127)));
    };

    /** One stem: with it goes everything that was chosen with it, by as much. */
    const pull = (event: ReactPointerEvent, note: StripNote) => {
        const base = useArrangementStore.getState().arrangement;
        if (event.button !== 0 || !base) return;
        event.stopPropagation();
        const ids = selected.has(note.id) ? [...selected] : [note.id];
        if (!selected.has(note.id)) useEditingContextStore.getState().setSelection('arrangement', { noteIds: ids });
        dragEdit(event, {
            label: 'Change how hard notes are played',
            edit: ({ clientY }) => setVelocity(base, ids, { mode: 'delta', amount: velocityAt(clientY) - note.velocity }).verbs,
        });
    };

    /** Across them: each takes the height the hand had over it. */
    const paint = (event: ReactPointerEvent) => {
        const base = useArrangementStore.getState().arrangement;
        if (event.button !== 0 || !base) return;
        event.stopPropagation();
        const left = ref.current!.getBoundingClientRect().left;
        const start = { x: event.clientX - left, velocity: velocityAt(event.clientY) };
        const ramp = event.altKey;
        const painted = new Map<string, number>();
        let last = start;
        dragEdit(event, {
            label: 'Draw how hard notes are played',
            after: 0,
            edit: ({ clientX, clientY }) => {
                const now = { x: clientX - left, velocity: velocityAt(clientY) };
                const from = ramp ? start : last;
                const [low, high] = [Math.min(from.x, now.x) - 3, Math.max(from.x, now.x) + 3];
                if (ramp) painted.clear();
                for (const note of notes) {
                    if (note.left < low || note.left > high) continue;
                    const along = now.x === from.x ? 1 : Math.max(0, Math.min(1, (note.left - from.x) / (now.x - from.x)));
                    painted.set(note.id, Math.round(from.velocity + (now.velocity - from.velocity) * along));
                }
                last = now;
                return [...painted].map(([noteId, vel]) => ({ kind: 'editNote' as const, noteId, patch: { vel } }));
            },
        });
    };

    return (
        <div ref={ref} className="piano-roll__velocity" style={{ height }} aria-hidden="true" onPointerDown={paint}>
            {notes.map((note) => <i key={note.key} data-velocity-of={note.id} className={selected.has(note.id) ? 'is-selected' : undefined} style={{ left: note.left, height: `${note.velocity / 127 * 100}%` }} onPointerDown={(event) => pull(event, note)} />)}
        </div>
    );
}
