import { useEffect, useMemo, useRef } from 'react';
import { useBindingSet } from '../../keymap/useKeymap';
import type { BindingEntry } from '../../keymap/types';
import { useEditingContextStore } from '../../store/editingContextStore';
import { buildChords, chopChosenNotes, invertChords, joinChosenNotes, toggleStepEntry } from './actions';

/** What the keys do inside a clip. Amounts are in squares of the grid, semitones, or steps of 0 to 127. */
export interface NoteEdits {
    selectAll: () => void;
    cut: () => void;
    copy: () => void;
    paste: () => void;
    remove: () => void;
    duplicate: () => void;
    nudge: (by: number) => void;
    transpose: (by: number) => void;
    velocity: (by: number) => void;
    lengthen: (by: number) => void;
    quantize: () => void;
    ghosts: () => void;
    /** Step entry: a note `semitone` above the octave's C, nothing for a square, or a square back. */
    step: (semitone: number) => void;
    rest: (by: number) => void;
    escape: () => void;
}

const EDITS: Record<string, (edits: NoteEdits) => void> = {
    selectAll: (edits) => edits.selectAll(),
    cut: (edits) => edits.cut(),
    copy: (edits) => edits.copy(),
    paste: (edits) => edits.paste(),
    delete: (edits) => edits.remove(),
    deleteBackspace: (edits) => edits.remove(),
    duplicate: (edits) => edits.duplicate(),
    nudgeLeft: (edits) => edits.nudge(-1),
    nudgeRight: (edits) => edits.nudge(1),
    nudgeLeftFine: (edits) => edits.nudge(-0.25),
    nudgeRightFine: (edits) => edits.nudge(0.25),
    transposeUp: (edits) => edits.transpose(1),
    transposeDown: (edits) => edits.transpose(-1),
    transposeOctaveUp: (edits) => edits.transpose(12),
    transposeOctaveDown: (edits) => edits.transpose(-12),
    velocityUp: (edits) => edits.velocity(10),
    velocityDown: (edits) => edits.velocity(-10),
    resizeShorter: (edits) => edits.lengthen(-1),
    resizeLonger: (edits) => edits.lengthen(1),
    quantize: (edits) => edits.quantize(),
    chord: buildChords,
    invert: invertChords,
    chop: chopChosenNotes,
    join: joinChosenNotes,
    ghosts: (edits) => edits.ghosts(),
    escape: (edits) => edits.escape(),
};

/** The letters of step entry, from C up. */
const STEP_LETTERS = [...'awsedftgyhuj'];

/** The keys of the clip one is inside of. What is not here, the tools among it, is the timeline's (`inherit`). */
export function useNoteKeys(clipId: string, trackId: string, edits: NoteEdits): void {
    const latest = useRef(edits);
    useEffect(() => { latest.current = edits; });
    useBindingSet(useMemo(() => {
        const context = () => useEditingContextStore.getState();
        const stepping = () => context().stepEntry.trackId === trackId;
        const entry = (id: string, run: (edits: NoteEdits) => void, guard = () => true): BindingEntry => ({
            actionId: `pianoroll.${id}`,
            guard: (event) => !event.repeat && guard(),
            run: () => { run(latest.current); return true; },
        });
        const octave = (by: number) => () => context().setStepEntry({ octave: Math.max(-1, Math.min(9, context().stepEntry.octave + by)) });
        return {
            id: `pianoroll:${clipId}`,
            scope: 'surface' as const,
            surface: 'pianoroll' as const,
            entries: [
                ...STEP_LETTERS.map((letter, semitone) => entry(`step.${letter}`, (now) => now.step(semitone), stepping)),
                entry('step.advance', (now) => now.rest(1), stepping),
                entry('step.retreat', (now) => now.rest(-1), stepping),
                entry('step.octaveDown', octave(-1), stepping),
                entry('step.octaveUp', octave(1), stepping),
                entry('tool.step', toggleStepEntry, () => !stepping()),
                ...Object.entries(EDITS).map(([id, edit]) => entry(id, edit)),
            ],
        };
    }, [clipId, trackId]));
}
