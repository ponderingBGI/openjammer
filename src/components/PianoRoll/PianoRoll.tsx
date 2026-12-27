/**
 * Inside a clip: its notes, where they are in the song. The bars, the grid and
 * the playhead are the timeline's own, and so is the lane; the clip only has
 * more room. At `at` 0 this looks like the clip's picture and at 1 it is there
 * to be played with, so going in is that picture growing under the hand.
 *
 * Every place in here is a tick of the song. A note's own tick counts from the
 * start of its source; `shift` is what lies between. In a clip that repeats a
 * note is there each time it is heard, and any of them is the note.
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Hint, IconClose } from '@openjammer/oj-ui';
import { announce } from '../../a11y/announce';
import { HINTS } from '../../hints';
import { barOf, barStart, barToTick, meterAt, timebase } from '../../song/time';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack, MidiSource } from '../../song/types';
import { copyNotes, drawNotes, eraseNotes, moveNotes, noteDragFloor, resizeNotes, roomOf, setVelocity, splitNotes, struckTogether, transposeNotes, trimClip, withRoom } from '../../song/ops';
import { clipName } from '../../song/clipName';
import type { Verb } from '../../song/verbs';
import { useInk } from '../../song/ink';
import { heardOf, roundAt, roundsOf, tickInSource } from '../../song/rounds';
import { copySelection, cutSelection, paste } from '../../song/editingActions';
import { gridAt, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { useTrackLaneViewStore, type PitchRange } from '../../store/trackLaneViewStore';
import { registerTimelineFrameWriter } from '../Arrangement/sharedAnimationFrame';
import { scrollAtEdge } from '../Arrangement/edgeScroll';
import { ClipSeams } from '../Arrangement/ClipSeams';
import { abortOwnedPointerGestures, ownPointerGesture } from '../Arrangement/pointerGestureLifetime';
import { CLIP_NAME_HEIGHT } from '../Arrangement/geometry';
import { chordFrom, inKey, stepInKey, stepsBetween, toKey } from '../../music/key';
import { auditionPianoRollNote, cancelPianoRollAuditions, duplicateNotes, quantizeChosenNotes, removeNotes, toggleStepEntry } from './actions';
import { songKey } from './songKey';
import { capture, dragEdit } from './dragEdit';
import { boxBetween, isBlackPitch, noteForce, pitchesShown, pitchName, resizeEdge, showPitches, type Box } from './geometry';
import { BendStrip } from './BendStrip';
import { BentNotes } from './BentNotes';
import { GhostNotes } from './GhostNotes';
import { HandFrame } from './HandFrame';
import { KeyChip } from './KeyChip';
import { useNoteKeys, type NoteEdits } from './useNoteKeys';
import { useWheel, wheelPitches } from './useWheel';
import { VelocityStrip } from './VelocityStrip';
import './PianoRoll.css';

interface Drawn {
    note: ArrangementNote & { id: string };
    tick: number;
    endTick: number;
    left: number;
    top: number;
    width: number;
    shift: number;
    /** It was heard before, in an earlier round. */
    again: boolean;
}

/** What a press puts down: a note, or a chord from its lowest note up. */
interface Cell {
    tick: number;
    endTick: number;
    pitch: number;
    pitches: number[];
}

/** A press that stays this long is no longer the start of a frame: the note is in the hand. */
const HOLD_MS = 200;

const keyOf = ({ note, shift }: Drawn): string => `${note.id}@${shift}`;

interface PianoRollProps {
    arrangement: Arrangement;
    track: ArrangementTrack;
    clip: ArrangementClip & { id: string };
    source: MidiSource;
    pxPerTick: number;
    /** The clip's height on screen, and where its pitches stand in it. */
    height: number;
    top: number;
    row: number;
    pitches: PitchRange;
    drums: boolean;
    /** How far it has opened, 0 to 1. */
    at: number;
    /** One is inside. While it closes again nothing in it answers. */
    active: boolean;
    visibleStartTick: number;
    visibleEndTick: number;
}

export function PianoRoll({ arrangement, track, clip, source, pxPerTick, height, top, row, pitches, drums, at, active, visibleStartTick, visibleEndTick }: PianoRollProps) {
    const trackId = track.id ?? track.ref;
    const rootRef = useRef<HTMLElement>(null);
    const fieldRef = useRef<HTMLDivElement>(null);
    const selectedIds = useEditingContextStore((state) => state.viewports.arrangement.selection.noteIds);
    const tool = useEditingContextStore((state) => state.viewports.arrangement.tool);
    const gridUnit = useEditingContextStore((state) => state.gridUnit);
    const snapMode = useEditingContextStore((state) => state.snapMode);
    const stepEntry = useEditingContextStore((state) => state.stepEntry);
    const stepping = stepEntry.trackId === trackId;
    const ghostNotes = useEditingContextStore((state) => state.ghostNotes);
    const drawLength = useEditingContextStore((state) => state.drawLength);
    const chosenStrip = useEditingContextStore((state) => state.noteStrip);
    /** A kit is not bent. */
    const below = drums ? 'velocity' : chosenStrip;
    const stayInKey = useEditingContextStore((state) => state.stayInKey);
    const key = useMemo(() => (drums ? null : songKey(arrangement)), [arrangement, drums]);
    /** The key that holds the hand. */
    const held = stayInKey ? key : null;
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const [marquee, setMarquee] = useState<Box | null>(null);
    /** The note a press would draw. */
    const [ghost, setGhost] = useState<Cell | null>(null);
    /** The one note Tab lands on: every note is a button, and the clip is one stop. */
    const [walkedTo, setWalkedTo] = useState<string | null>(null);

    const ppq = arrangement.ppq ?? 960;
    const tb = useMemo(() => timebase(arrangement), [arrangement]);
    const rounds = useMemo(() => roundsOf(clip), [clip]);
    const clipEnd = clip.startTick + clip.lengthTick;
    /** The clip grows to hold what is put behind its end, up to here. */
    const room = useMemo(() => roomOf(arrangement, clip), [arrangement, clip]);
    const fieldEnd = active ? Math.min(room, Math.max(clipEnd, visibleEndTick)) : clipEnd;
    /** One time the clip plays its notes, with the room behind the last of them. */
    const roundHere = (tick: number) => {
        const round = roundAt(clip, Math.min(tick, clipEnd - 1));
        return round.to === clipEnd ? { ...round, to: Math.max(clipEnd, room) } : round;
    };
    const strip = Math.max(0, height - top - row * (pitches.hi - pitches.lo + 1));
    const thick = Math.max(2, row - 1);
    const selected = useMemo(() => new Set(selectedIds), [selectedIds]);

    const heardNotes = useMemo(() => {
        const list: Array<{ note: Drawn['note']; tick: number; endTick: number; shift: number; again: boolean }> = [];
        for (let i = 0; i < source.notes.length; i++) {
            const note = source.notes[i]!;
            if (!note.id) continue;
            const occ = heardOf(note, clip, rounds);
            for (let index = 0; index < occ.length; index++) {
                const heard = occ[index]!;
                list.push({ note: note as Drawn['note'], tick: heard.tick, endTick: heard.endTick, shift: heard.shift, again: index > 0 });
            }
        }
        return list;
    }, [source.notes, clip, rounds]);
    const shown = useMemo((): Drawn[] => {
        const result: Drawn[] = [];
        const minPitch = pitches.lo - 1;
        const maxPitch = pitches.hi + 1;
        for (let i = 0; i < heardNotes.length; i++) {
            const item = heardNotes[i]!;
            if (item.tick >= visibleEndTick || item.endTick <= visibleStartTick || item.note.pitch <= minPitch || item.note.pitch >= maxPitch) continue;
            result.push({
                ...item,
                left: (item.tick - clip.startTick) * pxPerTick,
                top: (pitches.hi - item.note.pitch) * row + (row - thick) / 2,
                width: Math.max(2, (item.endTick - item.tick) * pxPerTick),
            });
        }
        return result;
    }, [heardNotes, visibleStartTick, visibleEndTick, pitches.lo, pitches.hi, clip.startTick, pxPerTick, row, thick]);

    // ── Where a hand is ─────────────────────────────────────────────────────
    const { gridUnitTicks: grid } = gridAt(tb, gridUnit, clip.startTick, pxPerTick);
    const cell = grid ?? ppq / 4;
    const placeOf = (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
        const box = fieldRef.current!.getBoundingClientRect();
        return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const tickOf = (x: number) => Math.max(clip.startTick, Math.min(room, clip.startTick + x / pxPerTick));
    const pitchOf = (y: number) => Math.max(0, Math.min(127, Math.ceil(pitches.hi - y / row)));
    const snap = (tick: number, without: ReadonlySet<string> | null = null, invert = false) => {
        const radius = 18 / pxPerTick + 1;
        const anchors: number[] = [clip.startTick, clipEnd];
        for (let i = 0; i < heardNotes.length; i++) {
            const item = heardNotes[i]!;
            if (without?.has(item.note.id)) continue;
            if (Math.abs(item.tick - tick) <= radius) anchors.push(item.tick);
            if (Math.abs(item.endTick - tick) <= radius) anchors.push(item.endTick);
        }
        const result = snapTimeline({ rawTick: tick, ...gridAt(tb, gridUnit, tick, pxPerTick), anchorTicks: anchors, pxPerTick, mode: snapMode, invert });
        useEditingContextStore.getState().setSnapIndicatorTick(result.indicatorTick);
        return Math.round(result.tick);
    };
    /** Where a note may begin. By itself the grid is as fine as one sees it, and a long note begins on a broader one: a chord for a bar on a beat. */
    const beginsOn = (long: number) => {
        if (!grid || drums || gridUnit !== 'adaptive') return grid;
        return Math.max(grid, long >= meterAt(tb, clip.startTick).ticksPerBar ? ppq : long >= 2 * ppq ? ppq / 2 : long >= ppq ? ppq / 4 : 0);
    };
    /** What a press puts where the hand is: on the grid, as long as the note that was touched last, up to the next one on its key. */
    const cellOf = ({ x, y }: { x: number; y: number }, long = drums ? cell : drawLength ?? cell): Cell => {
        const tick = tickOf(x);
        const round = tick < clipEnd ? roundAt(clip, tick) : roundHere(tick);
        const step = beginsOn(long);
        const bar = barStart(tb, tick);
        const from = snapMode === 'magnetic' && step ? Math.max(round.from, Math.round(bar + Math.floor((tick - bar) / step) * step)) : Math.round(tick);
        const pitch = held ? toKey(pitchOf(y), held) : pitchOf(y);
        let next = round.to;
        for (let i = 0; i < heardNotes.length; i++) {
            const item = heardNotes[i]!;
            if (item.note.pitch === pitch && item.tick > from && item.tick < next) next = item.tick;
        }
        return { tick: from, endTick: Math.min(next, Math.round(from + long)), pitch, pitches: chord ? chordFrom(chord, pitch, key) : [pitch] };
    };

    // ── What it does ────────────────────────────────────────────────────────
    const store = () => useArrangementStore.getState();
    const keep = (verbs: Verb[]) => { store().apply(withRoom(store().arrangement!, verbs, clip.id)); };
    /** Pull the clip's end: longer or shorter, on the grid. A press alone gives it one more bar. */
    const pullEnd = (event: ReactPointerEvent) => {
        event.stopPropagation();
        const base = store().arrangement;
        if (event.button !== 0 || !base) return;
        const from = placeOf(event).x;
        const to = (tick: number) => trimClip(base, [clip.id], 'end', Math.max(clip.startTick + cell, clip.round ? tick : Math.min(room, tick))).verbs;
        dragEdit(event, {
            label: 'Change clip length',
            edit: (now) => {
                const raw = clipEnd + (placeOf(now).x - from) / pxPerTick;
                const free = now.ctrlKey || now.metaKey;
                return to(Math.round(snapTimeline({ rawTick: raw, ...gridAt(tb, gridUnit, raw, pxPerTick), pxPerTick, mode: snapMode, invert: free }).tick));
            },
            end: ({ dragged, kept }) => { if (kept && !dragged) store().apply(to(barToTick(tb, barOf(tb, clipEnd) + 1))); },
        });
    };
    /** The next note is as this one is now: as long, and played as hard. */
    const takeAfter = (noteId: string) => {
        const now = store().arrangement?.sources?.[source.id];
        const note = now?.kind === 'midi' ? now.notes.find((item) => item.id === noteId) : undefined;
        if (note && !drums) useEditingContextStore.setState({ drawLength: note.durTick, drawVelocity: note.vel ?? 96 });
    };
    const choose = (noteIds: string[]) => useEditingContextStore.getState().setSelection('arrangement', { noteIds });
    const voices = useRef<{ pitch: number; token: number }[]>([]);
    const quiet = () => {
        for (const { pitch, token } of voices.current) auditionPianoRollNote(track.ref, pitch, 0, 'off', token);
        voices.current = [];
    };
    const sound = (pitches: readonly number[], velocity = 96) => {
        if (voices.current.map(({ pitch }) => pitch).join() === pitches.join()) return;
        quiet();
        voices.current = pitches.flatMap((pitch) => {
            const token = auditionPianoRollNote(track.ref, pitch, velocity, 'on');
            return token === null ? [] : [{ pitch, token }];
        });
    };
    const soundBriefly = (pitches: readonly number[], velocity?: number) => { sound(pitches, velocity); window.setTimeout(quiet, 140); };

    const draw = ({ tick, endTick, pitches: put }: Cell, heard = false) => {
        const song = store().arrangement;
        if (!song || endTick <= tick) return;
        const start = tickInSource(clip, tick);
        const there = put.flatMap((pitch) => source.notes.find((note) => note.pitch === pitch && note.tick === start)?.id ?? []);
        if (there.length === put.length) return choose(there);
        const end = Math.min(endTick, roundHere(tick).to);
        // On a kit a note is a hit, however long the square is.
        const durTick = drums ? Math.min(end - tick, ppq / 4) : end - tick;
        const { drawVelocity } = useEditingContextStore.getState();
        if (!drums) useEditingContextStore.setState({ drawLength: Math.max(1, Math.round(durTick)) });
        const result = drawNotes(song, clip.id, put.map((pitch) => ({ tick: start, durTick: Math.max(1, Math.round(durTick)), pitch, vel: drawVelocity })), store().mintId);
        store().apply(withRoom(song, result.verbs, clip.id));
        choose([...there, ...result.selectedNoteIds ?? []]);
        if (!heard) soundBriefly(put, drawVelocity);
    };
    /** Rub notes out: everything the stroke goes over, in one step of undo. */
    const rub = (event: ReactPointerEvent) => {
        const base = store().arrangement;
        if (!base) return;
        const gone = new Set<string>();
        let last = placeOf(event);
        dragEdit(event, {
            label: 'Erase notes',
            after: 0,
            edit: (now) => {
                const to = placeOf(now);
                // Along the way too: a quick hand is only seen here and there.
                const steps = Math.max(1, Math.ceil(Math.hypot(to.x - last.x, to.y - last.y) / 4));
                for (let step = 0; step <= steps; step++) {
                    const x = last.x + (to.x - last.x) * step / steps;
                    const y = last.y + (to.y - last.y) * step / steps;
                    for (let i = 0; i < heardNotes.length; i++) {
                        const item = heardNotes[i]!;
                        const left = (item.tick - clip.startTick) * pxPerTick;
                        const width = Math.max(2, (item.endTick - item.tick) * pxPerTick);
                        const noteTop = (pitches.hi - item.note.pitch) * row + (row - thick) / 2;
                        if (x >= left && x <= left + width && y >= noteTop && y <= noteTop + thick) gone.add(item.note.id);
                    }
                }
                last = to;
                return eraseNotes(base, { noteIds: [...gone] }).verbs;
            },
            end: ({ kept }) => {
                if (!kept || !gone.size) return;
                choose([]);
                announce(gone.size === 1 ? 'Note erased.' : `${gone.size} notes erased.`);
            },
        });
    };

    /** Cut a note where the hand is: on the grid, or just there when the grid is its own edge. */
    const cut = (event: ReactPointerEvent, item: Drawn) => {
        const song = store().arrangement;
        if (!song) return;
        const raw = tickOf(placeOf(event).x);
        const least = Math.max(1, Math.round(ppq / 8));
        const free = event.ctrlKey || event.metaKey;
        for (const tick of free ? [raw] : [snap(raw, new Set([item.note.id])), raw]) {
            const result = splitNotes(song, [item.note.id], Math.round(tick - item.shift), store().mintId, least);
            if (!result.verbs.length) continue;
            store().apply(result.verbs);
            choose(result.selectedNoteIds ?? []);
            announce('Note split.');
            break;
        }
        useEditingContextStore.getState().setSnapIndicatorTick(null);
    };

    /** So many steps up or down in the key that holds the hand. */
    const inSteps = (steps: number) => (pitch: number) => (held && steps ? stepInKey(pitch, steps, held) : pitch);

    /** Take a note: by its ends it gets longer or shorter, else it moves, and with Alt a copy does; Ctrl is free of the grid, as for clips. What is chosen goes along. */
    const take = (event: ReactPointerEvent, item: Drawn) => {
        const base = store().arrangement;
        if (!base) return;
        const { id } = item.note;
        const more = event.shiftKey;
        const was = selected.has(id);
        const ids = was ? selectedIds : more ? [...selectedIds, id] : [id];
        if (!was) choose(ids);
        sound([item.note.pitch], item.note.vel);
        const from = placeOf(event);
        const edge = resizeEdge(from.x - item.left, item.width);
        /** The copies, from the first moment Alt is held. */
        let copies: string[] | null = null;
        let copying = false;
        const moving = new Set(ids);
        dragEdit(event, {
            label: edge ? 'Resize notes' : event.altKey ? 'Copy notes' : 'Move notes',
            edit: (now) => {
                const place = placeOf(now);
                const grabbed = edge === 'end' ? item.endTick : item.tick;
                copying = !edge && now.altKey;
                // A copy lands on its own original too: what stays is there to land on.
                const deltaTick = snap(grabbed + (place.x - from.x) / pxPerTick, copying ? null : moving, now.ctrlKey || now.metaKey) - grabbed;
                if (edge) return resizeNotes(base, ids, edge, { deltaTick, mode: now.shiftKey ? 'absolute' : 'relative' }).verbs;
                const rows = Math.round((from.y - place.y) / row);
                const under = Math.max(0, Math.min(127, item.note.pitch + rows));
                const by = held && rows ? inSteps(stepsBetween(item.note.pitch, under, held)) : rows;
                sound([typeof by === 'number' ? under : by(item.note.pitch)], item.note.vel);
                if (!copying) return moveNotes(base, ids, deltaTick, by).verbs;
                const made = copies ??= ids.map(() => store().mintId('note'));
                let next = 0;
                return withRoom(base, copyNotes(base, ids, deltaTick, by, () => made[next++]!).verbs, clip.id);
            },
            end: ({ dragged, kept }) => {
                quiet();
                useEditingContextStore.getState().setSnapIndicatorTick(null);
                if (kept) takeAfter(id);
                if (dragged && kept && copying && copies) choose(copies);
                else if (!dragged && kept && was) choose(more ? selectedIds.filter((other) => other !== id) : [id]);
            },
        });
    };

    /** Paint notes one behind the other along a row, on the grid, for as far as the hand goes: hits on a kit, a pulse on a key. */
    const paint = (event: ReactPointerEvent) => {
        const base = store().arrangement;
        if (!base) return;
        const first = cellOf(placeOf(event));
        const step = drums ? cell : Math.max(cell, drawLength ?? cell);
        const durTick = Math.max(1, Math.round(drums ? Math.min(step, ppq / 4) : step));
        const { drawVelocity } = useEditingContextStore.getState();
        const made = new Map<number, string>();
        const inputs = (from: number, to: number) => {
            const put = new Map<number, { id: string; tick: number; durTick: number; pitch: number; vel: number }>();
            for (let at = from; at <= to && at < room; at += step) {
                const tick = Math.round(tickInSource(clip, at));
                if (!made.has(tick)) made.set(tick, store().mintId('note'));
                put.set(tick, { id: made.get(tick)!, tick, durTick: Math.min(durTick, Math.round((at < clipEnd ? roundAt(clip, at) : roundHere(at)).to - at)), pitch: first.pitch, vel: drawVelocity });
            }
            return [...put.values()].filter((note) => note.durTick > 0);
        };
        let put: string[] = [];
        setGhost(null);
        soundBriefly([first.pitch], drawVelocity);
        dragEdit(event, {
            label: 'Paint notes',
            after: 0,
            edit: (now) => {
                const cells = Math.floor((tickOf(placeOf(now).x) - first.tick) / step);
                const from = first.tick + Math.min(0, Math.max(cells, -Math.floor((first.tick - clip.startTick) / step))) * step;
                const result = drawNotes(base, clip.id, inputs(from, first.tick + Math.max(0, cells) * step), store().mintId);
                put = result.selectedNoteIds ?? [];
                return withRoom(base, result.verbs, clip.id);
            },
            end: ({ kept }) => { if (kept) choose(put); },
        });
    };

    /** Draw a note that stays in the hand: it goes up and down with it, heard all the while, and is as long as the hand goes. */
    const pencil = (event: ReactPointerEvent, long: number | undefined = cell) => {
        const at = placeOf(event);
        const start = cellOf(at, long);
        const { drawVelocity } = useEditingContextStore.getState();
        let note = start;
        const release = ownPointerGesture(event.pointerId, {
            move: (native) => {
                const to = placeOf(native);
                const pulled = Math.abs(to.x - at.x) < 3 ? null : snap(tickOf(to.x));
                // As it gets longer its start goes to the broader grid too.
                const here = cellOf({ x: at.x, y: to.y }, pulled === null ? long : Math.max(cell, pulled - tickOf(at.x)));
                const end = pulled ?? here.endTick;
                note = end < here.tick ? { ...here, tick: end } : { ...here, endTick: Math.max(here.tick + noteDragFloor(ppq), end) };
                sound(note.pitches, drawVelocity);
                setGhost(note);
            },
            commit: () => { finish(); draw(note, true); },
            abort: () => finish(),
        }, 'pianoroll', scrollAtEdge(event, 'x'));
        const finish = () => { release(); quiet(); setGhost(null); useEditingContextStore.getState().setSnapIndicatorTick(null); };
        capture(event);
        setGhost(note);
        sound(start.pitches, drawVelocity);
    };

    /** The note the last press put there, and how many presses there were since: a double click is not meant to take it away again. */
    const fresh = useRef<{ id: string | undefined; presses: number }>({ id: undefined, presses: 0 });
    /**
     * A pull chooses the notes under a frame, seen while it is drawn. A press alone puts a note there, with a chord
     * in the hand that chord from there up, or lets go of the several that are chosen. Held still a moment, the note is in the hand: up and down it is searched for.
     */
    const frame = (event: ReactPointerEvent) => {
        const from = placeOf(event);
        const put = tool === 'select' && !event.shiftKey && (selectedIds.length < 2 || chord) ? cellOf(from) : null;
        let pulled = false;
        const before = event.shiftKey ? selectedIds : [];
        const context = useEditingContextStore.getState();
        context.beginSelectionOp('arrangement');
        choose(before);
        const hold = window.setTimeout(() => {
            if (!put || pulled) return;
            release();
            context.commitSelectionOp('arrangement');
            pencil(event, drawLength ?? cell);
        }, HOLD_MS);
        const letGo = ownPointerGesture(event.pointerId, {
            move: (native) => {
                const box = boxBetween(from, placeOf(native));
                if (!pulled && Math.hypot(box.width, box.height) < 3) return;
                pulled = true;
                setGhost(null);
                setMarquee(box);
                const under = heardNotes.filter((item) => {
                    const left = (item.tick - clip.startTick) * pxPerTick;
                    const width = Math.max(2, (item.endTick - item.tick) * pxPerTick);
                    const noteTop = (pitches.hi - item.note.pitch) * row + (row - thick) / 2;
                    return left < box.x + box.width && left + width > box.x && noteTop < box.y + box.height && noteTop + thick > box.y;
                });
                choose([...new Set([...before, ...under.map((item) => item.note.id)])]);
            },
            commit: () => {
                release();
                setMarquee(null);
                context.commitSelectionOp('arrangement');
                if (pulled || !put) return;
                setGhost(null);
                draw(put);
                fresh.current = { id: useEditingContextStore.getState().viewports.arrangement.selection.noteIds[0], presses: 0 };
            },
            abort: () => { release(); setMarquee(null); context.abortSelectionOp('arrangement'); },
        }, 'pianoroll', scrollAtEdge(event, 'x'));
        const release = () => { window.clearTimeout(hold); letGo(); };
        capture(event);
    };

    const pressNote = (event: ReactPointerEvent, item: Drawn) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        if (tool === 'erase') rub(event);
        else if (tool === 'knife') cut(event, item);
        else take(event, item);
    };
    const pressField = (event: ReactPointerEvent) => {
        event.stopPropagation();
        if (event.button !== 0) return;
        if (tool === 'erase') rub(event);
        else if (tool === 'draw' || event.ctrlKey || event.metaKey) (drums || event.shiftKey ? paint : pencil)(event);
        else frame(event);
    };
    const hover = (event: ReactPointerEvent) => {
        if (event.buttons || event.pointerType === 'touch') return;
        const over = (event.target as Element).closest('.piano-roll-note, .piano-roll__hand');
        // With several notes chosen that are no chord a press puts none there.
        const next = over || (tool === 'select' && selectedIds.length > 1 && !chord) || tool === 'erase' || tool === 'knife' ? null : cellOf(placeOf(event));
        if (next?.tick !== ghost?.tick || next?.pitches.join() !== ghost?.pitches.join()) setGhost(next);
    };

    // ── The wheel ───────────────────────────────────────────────────────────
    /** With Alt, chosen notes are played harder or softer. One turn of the wheel is one step of undo. */
    const turn = useRef<{ gesture: number; base: Arrangement; amount: number; timer: number } | null>(null);
    const endTurn = () => {
        if (!turn.current) return;
        window.clearTimeout(turn.current.timer);
        store().commitGesture(turn.current.gesture);
        turn.current = null;
    };
    useWheel(rootRef, (event) => {
        if (!event.altKey || event.ctrlKey || event.metaKey || !selectedIds.length) return wheelPitches(event, { pitches, row, top: fieldRef.current!.getBoundingClientRect().top, drums });
        event.preventDefault();
        event.stopPropagation();
        turn.current ??= { gesture: store().beginGesture('Change how hard notes are played'), base: arrangement, amount: 0, timer: 0 };
        turn.current.amount += (event.shiftKey ? 10 : 1) * ((event.deltaY || event.deltaX) < 0 ? 1 : -1);
        store().previewGesture(setVelocity(turn.current.base, selectedIds, { mode: 'delta', amount: turn.current.amount }).verbs);
        window.clearTimeout(turn.current.timer);
        turn.current.timer = window.setTimeout(endTurn, 180);
    });

    // ── The keys ────────────────────────────────────────────────────────────
    const once = useMemo(() => heardNotes.filter((item) => !item.again), [heardNotes]);
    const inOrder = useMemo(() => [...once].sort((a, b) => a.tick - b.tick || b.note.pitch - a.note.pitch), [once]);
    const tabStop = [walkedTo, selectedIds[0]].flatMap((id) => shown.find((item) => item.note.id === id) ?? [])[0] ?? shown[0];
    /** With nothing chosen the arrows go from note to note. */
    const walk = (by: number) => {
        const from = inOrder.findIndex((item) => item.note.id === tabStop?.note.id);
        const next = inOrder[Math.max(0, Math.min(inOrder.length - 1, from + by))];
        if (!next) return;
        const view = useEditingContextStore.getState();
        if (next.tick < visibleStartTick || next.tick >= visibleEndTick) view.setViewport('arrangement', { leftTick: Math.max(0, next.tick - (visibleEndTick - visibleStartTick) / 3) });
        useTrackLaneViewStore.getState().lookInside({ pitches: showPitches(pitches, next.note.pitch, next.note.pitch) });
        setWalkedTo(next.note.id);
        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(next.note.id)}"]`)?.focus({ preventScroll: true }));
    };
    const chosen = useMemo(() => (selected.size === 0 ? [] : once.filter((item) => selected.has(item.note.id))), [once, selected]);
    /** The chord in the hand: one that is chosen, all of it struck together. A press puts it down again. */
    const chord = !drums && chosen.length > 1 && chosen.length === selectedIds.length && struckTogether(chosen.map((item) => item.note), ppq).length === 1 ? chosen.map((item) => item.note.pitch) : null;
    const edits: NoteEdits = {
        selectAll: () => choose(source.notes.flatMap((note) => (note.id ? [note.id] : []))),
        cut: () => cutSelection(),
        copy: () => copySelection(),
        paste: () => paste({ notes: true }),
        remove: () => removeNotes(selectedIds),
        duplicate: duplicateNotes,
        nudge: (by) => {
            if (!chosen.length) return walk(Math.sign(by));
            store().apply(moveNotes(store().arrangement!, selectedIds, Math.round(by * cell) || Math.sign(by), 0).verbs);
        },
        transpose: (by) => {
            if (!chosen.length) return walk(-Math.sign(by));
            const step = held && Math.abs(by) === 1 ? inSteps(by) : null;
            const { verbs } = step ? moveNotes(store().arrangement!, selectedIds, 0, step) : transposeNotes(store().arrangement!, selectedIds, by);
            store().apply(verbs);
            if (verbs.length) soundBriefly([step ? step(chosen[0]!.note.pitch) : chosen[0]!.note.pitch + by], chosen[0]!.note.vel);
        },
        velocity: (by) => { if (chosen.length) store().apply(setVelocity(store().arrangement!, selectedIds, { mode: 'delta', amount: by }).verbs); },
        lengthen: (by) => { if (chosen.length) keep(chosen.map(({ note }) => ({ kind: 'editNote' as const, noteId: note.id, patch: { durTick: Math.max(1, Math.round(note.durTick + by * cell)) } }))); },
        quantize: quantizeChosenNotes,
        ghosts: () => useEditingContextStore.setState({ ghostNotes: !ghostNotes }),
        step: (semitone) => {
            const { octave, positionTick, velocity } = stepEntry;
            const pitch = Math.max(0, Math.min(127, (octave + 1) * 12 + semitone));
            if (positionTick >= room) return;
            const song = store().arrangement!;
            const result = drawNotes(song, clip.id, [{ tick: Math.round(tickInSource(clip, positionTick)), durTick: Math.round(Math.min(cell, roundHere(positionTick).to - positionTick)), pitch, vel: velocity }], store().mintId);
            keep(result.verbs);
            choose(result.selectedNoteIds ?? []);
            useEditingContextStore.getState().setStepEntry({ positionTick: positionTick + cell, pitch });
            soundBriefly([pitch], velocity);
        },
        rest: (by) => {
            // Back takes the note one just put in along.
            if (by < 0) removeNotes(selectedIds);
            useEditingContextStore.getState().setStepEntry({ positionTick: Math.max(clip.startTick, Math.min(room, stepEntry.positionTick + by * cell)) });
        },
        escape: () => { if (stepping) toggleStepEntry(); else if (selectedIds.length) useEditingContextStore.getState().clearSelection('arrangement'); else useTrackLaneViewStore.getState().leaveClip(); },
    };
    useNoteKeys(clip.id, trackId, edits);

    // ── What it shows by itself ─────────────────────────────────────────────
    useEffect(() => { if (active) rootRef.current?.focus({ preventScroll: true }); }, [active]);
    useEffect(() => () => {
        abortOwnedPointerGestures('pianoroll');
        cancelPianoRollAuditions();
    }, []);
    const endTurnRef = useRef(endTurn);
    useEffect(() => { endTurnRef.current = endTurn; });
    useEffect(() => () => endTurnRef.current(), []);

    // Moved out of sight by a key, a note takes the view along.
    const [low, high] = [Math.min(...chosen.map((item) => item.note.pitch)), Math.max(...chosen.map((item) => item.note.pitch))];
    const view = useRef(pitches);
    useEffect(() => { view.current = pitches; });
    useEffect(() => {
        if (!active || !Number.isFinite(low)) return;
        const next = showPitches(view.current, low, high);
        if (next !== view.current) useTrackLaneViewStore.getState().lookInside({ pitches: next });
    }, [active, low, high]);
    // And so does a key that is played.
    useEffect(() => {
        if (!active || drums) return;
        return useInk.subscribe(({ phrases }, { phrases: before }) => {
            if (phrases === before) return;
            const played = phrases.filter((phrase) => phrase.on === track.ref).at(-1)?.notes.at(-1);
            const next = played?.down === 'key' ? showPitches(view.current, played.pitch, played.pitch) : view.current;
            if (next !== view.current) useTrackLaneViewStore.getState().lookInside({ pitches: next });
        });
    }, [active, drums, track.ref]);

    // Notes and their keys light up as they sound.
    const sounding = useRef(shown);
    useEffect(() => { sounding.current = shown; });
    useEffect(() => {
        if (!isPlaying) return;
        const root = rootRef.current;
        const lane = root?.closest('[data-track-id]');
        const mark = (tick: number) => {
            const now = sounding.current.filter((item) => item.tick <= tick && item.endTick > tick);
            const notes = new Set(now.map(keyOf));
            const keys = new Set(now.map((item) => String(item.note.pitch)));
            for (const element of root?.querySelectorAll<HTMLElement>('[data-heard]') ?? []) element.classList.toggle('is-sounding', notes.has(element.dataset.heard!));
            for (const element of lane?.querySelectorAll<HTMLElement>('[data-key]') ?? []) element.classList.toggle('is-sounding', keys.has(element.dataset.key!));
        };
        const stop = registerTimelineFrameWriter(() => mark(useArrangementStore.getState().currentTick()));
        return () => { stop(); mark(-1); };
    }, [isPlaying]);

    return (
        <section
            ref={rootRef}
            className={`piano-roll${drums ? ' is-drums' : ''}`}
            style={{ left: clip.startTick * pxPerTick, width: Math.max(1, clip.lengthTick * pxPerTick), height, '--open': at } as CSSProperties}
            aria-label={`${clip.name ?? track.name ?? track.ref}, ${source.notes.length === 1 ? 'one note' : `${source.notes.length} notes`}`}
            tabIndex={-1}
            inert={!active}
            data-tool={tool}
            data-keymap-surface="pianoroll"
            data-keymap-set-id={`pianoroll:${clip.id}`}
        >
            <header className="piano-roll__name" style={{ height: CLIP_NAME_HEIGHT }} onPointerDown={(event) => event.stopPropagation()}>
                <span>
                    {clipName(clip, source, track.name ?? track.ref)}
                    <Hint {...HINTS.leaveClip}><button type="button" aria-label="Out of the clip" onClick={() => useTrackLaneViewStore.getState().leaveClip()}><IconClose size={11} /></button></Hint>
                    {key && <KeyChip songKey={key} set={arrangement.key !== undefined} />}
                </span>
            </header>
            <div
                ref={fieldRef}
                className="piano-roll__field"
                style={{ top, bottom: strip, width: Math.max(1, (fieldEnd - clip.startTick) * pxPerTick) }}
                onPointerDownCapture={() => { fresh.current.presses++; }}
                onPointerDown={pressField}
                onPointerMove={hover}
                onPointerLeave={() => setGhost(null)}
                onDoubleClick={(event) => {
                    event.stopPropagation();
                    if (tool !== 'select') return;
                    const place = placeOf(event);
                    const under = shown.find((item) => place.x >= item.left && place.x <= item.left + item.width && place.y >= item.top && place.y <= item.top + thick);
                    // The first press of the two may have put it there.
                    if (under && !(under.note.id === fresh.current.id && fresh.current.presses < 2)) removeNotes([under.note.id]);
                }}
            >
                {pitchesShown(pitches).map((pitch) => {
                    const [out, root] = key ? [!inKey(pitch, key), (pitch - key.root) % 12 === 0] : [isBlackPitch(pitch), pitch % 12 === 0];
                    return (out || root) && <i key={pitch} className={`piano-roll__row${out ? ' is-out' : ' is-root'}`} style={{ top: (pitches.hi - pitch) * row, height: row }} />;
                })}
                {ghostNotes && !drums && <GhostNotes arrangement={arrangement} trackId={trackId} fromTick={visibleStartTick} toTick={visibleEndTick} originTick={clip.startTick} pxPerTick={pxPerTick} row={row} pitches={pitches} />}
                <ClipSeams clip={clip} pxPerTick={pxPerTick} />
                {fieldEnd > clipEnd && <i className="piano-roll__room" style={{ left: clip.lengthTick * pxPerTick }} />}
                {ghost?.pitches.map((pitch) => <i key={pitch} className={`piano-roll-note piano-roll-note--draw${tool === 'draw' ? ' is-sure' : ''}`} style={{ left: (ghost.tick - clip.startTick) * pxPerTick, width: Math.max(2, (ghost.endTick - ghost.tick) * pxPerTick), top: (pitches.hi - pitch) * row + (row - thick) / 2, height: thick }} />)}
                {shown.map((item) => (
                    <button
                        key={keyOf(item)}
                        type="button"
                        data-note-id={item.note.id}
                        data-heard={keyOf(item)}
                        className={`piano-roll-note${selected.has(item.note.id) ? ' is-selected' : ''}${item.again ? ' is-again' : ''}`}
                        style={{ left: item.left, top: item.top, width: item.width, height: thick, '--note-force': `${noteForce(item.note.vel) * 100}%` } as CSSProperties}
                        aria-label={pitchName(item.note.pitch)}
                        aria-pressed={selected.has(item.note.id)}
                        tabIndex={item === tabStop ? 0 : -1}
                        onFocus={() => setWalkedTo(item.note.id)}
                        onClick={(event) => { if (event.detail === 0) choose([item.note.id]); }}
                        onPointerDown={(event) => pressNote(event, item)}
                        onPointerMove={(event) => { if (!event.buttons) event.currentTarget.style.cursor = tool === 'select' && resizeEdge(placeOf(event).x - item.left, item.width) ? 'ew-resize' : ''; }}
                    />
                ))}
                <BentNotes
                    source={source} row={row} pxPerTick={pxPerTick} seen={{ from: (visibleStartTick - clip.startTick) * pxPerTick, to: (visibleEndTick - clip.startTick) * pxPerTick }}
                    notes={shown.map((item) => ({ key: keyOf(item), left: item.left, width: item.width, middle: item.top + thick / 2, fromTick: clip.startTick - item.shift }))}
                />
                {chosen.length > 1 && tool === 'select' && !marquee && <HandFrame arrangement={arrangement} clip={clip} notes={chosen.map((item) => ({ ...item, top: (pitches.hi - item.note.pitch) * row + (row - thick) / 2 }))} ppq={ppq} pxPerTick={pxPerTick} thick={thick} snap={snap} drums={drums} />}
                {stepping && <i className="piano-roll__step" style={{ left: (stepEntry.positionTick - clip.startTick) * pxPerTick, top: (pitches.hi - stepEntry.pitch) * row, width: cell * pxPerTick, height: row }} />}
                {marquee && <i className="piano-roll__marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
            </div>
            {!clip.locked && <Hint {...HINTS.clipEnd} describe={false}><i className="piano-roll__end" onPointerDown={pullEnd} /></Hint>}
            {below === 'velocity'
                ? <VelocityStrip notes={shown.map((item) => ({ key: keyOf(item), id: item.note.id, left: item.left, velocity: item.note.vel ?? 96 }))} selected={selected} height={strip} />
                : <BendStrip strip={below} clip={clip} source={source} pxPerTick={pxPerTick} height={strip} visibleStartTick={visibleStartTick} visibleEndTick={visibleEndTick} />}
        </section>
    );
}
