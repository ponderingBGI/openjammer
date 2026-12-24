/** What a hand can do to the notes that are chosen, in the ring of tools: the ways are those of a clip (`Arrangement/clipTools.tsx`). */

import { IconBin, IconChop, IconChord, IconDuplicate, IconJoin, IconOnGrid, IconScissors } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { tickInSource } from '../../song/rounds';
import { useEditingContextStore } from '../../store/editingContextStore';
import { keysOf } from '../../store/keybindingsStore';
import type { RingTool } from '../Ring/ToolRing';
import { wouldBe } from '../Ring/wouldBe';
import { buildChords, chopChosenNotes, choppedNotes, cutsNote, joinChosenNotes, duplicateNotes, noteDuplicateStep, notesInHand, quantizeChosenNotes, quantizedNotes, removeNotes, splitChosenNotes } from './actions';

/** The tools for the chosen notes. `ticks`: where in the song the hand is, the best place for a cut first. */
export function noteTools(ticks: readonly number[]): RingTool[] {
    const hand = notesInHand();
    if (!hand?.notes.length) return [];
    const { pxPerTick } = useEditingContextStore.getState().viewports.arrangement;
    const elements = (ids: readonly string[]) => ids.flatMap((id) => [...document.querySelectorAll<HTMLElement>(`[data-note-id="${CSS.escape(id)}"]`)]);
    const start = new Map(hand.notes.map((note) => [note.id, note.tick]));
    const cutAt = (tick: number) => hand.notes.filter((note) => cutsNote(hand, note, tick)).map((note) => note.id);
    const atTick = ticks.find((tick) => cutAt(tick).length) ?? -1;
    const cut = cutAt(atTick);
    /** How far each note goes to come onto the grid. */
    const off = new Map(quantizedNotes(hand).verbs.flatMap((verb) => (verb.kind === 'editNote' && verb.patch.tick !== undefined && start.has(verb.noteId) ? [[verb.noteId, verb.patch.tick - start.get(verb.noteId)!]] : [])));

    const tools: (RingTool | false)[] = [
        !hand.drums && { id: 'chord', way: 45, icon: <IconChord />, hint: { ...HINTS.notesChord, keys: keysOf('pianoroll.chord') }, run: buildChords },
        { id: 'duplicate', way: 90, icon: <IconDuplicate />, hint: { ...HINTS.cardDuplicate, keys: keysOf('pianoroll.duplicate') }, run: duplicateNotes, show: () => wouldBe('duplicate', elements(hand.noteIds), () => noteDuplicateStep(hand) * pxPerTick) },
        off.size > 0 && { id: 'grid', way: 135, icon: <IconOnGrid />, hint: { ...HINTS.notesOnGrid, keys: keysOf('pianoroll.quantize') }, run: quantizeChosenNotes, show: () => wouldBe('grid', elements([...off.keys()]), (element) => off.get(element.dataset.noteId!)! * pxPerTick) },
        { id: 'remove', way: 180, icon: <IconBin />, hint: { ...HINTS.cardRemove, keys: keysOf('pianoroll.delete') }, run: () => removeNotes(hand.noteIds), show: () => wouldBe('remove', elements(hand.noteIds)) },
        hand.notes.length > 1 && !hand.drums && { id: 'join', way: 225, icon: <IconJoin />, hint: { ...HINTS.notesJoin, keys: keysOf('pianoroll.join') }, run: joinChosenNotes },
        choppedNotes(hand).verbs.length > 0 && { id: 'chop', way: 270, icon: <IconChop />, hint: { ...HINTS.notesChop, keys: keysOf('pianoroll.chop') }, run: chopChosenNotes },
        cut.length > 0 && { id: 'split', way: 315, icon: <IconScissors />, hint: HINTS.splitHere, run: () => splitChosenNotes(atTick), show: () => wouldBe('split', elements(cut), (element) => (tickInSource(hand.clip, atTick) - start.get(element.dataset.noteId!)!) * pxPerTick) },
    ];
    return tools.filter((tool) => tool !== false);
}
