/**
 * Inside a clip: its notes, where they are in the song. The bars, the grid and
 * the playhead are the timeline's own, and so is the lane; the clip only has
 * more room. At `at` 0 this looks like the clip's picture and at 1 it is there
 * to be played with, so going in is that picture growing under the hand.
 *
 * Every place in here is a tick of the song. A note's own tick counts from the
 * start of its source; `shift` is what lies between.
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Hint, IconClose } from '@openjammer/oj-ui';
import { announce } from '../../a11y/announce';
import { HINTS } from '../../hints';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack, MidiSource } from '../../song/types';
import { copyNotes, drawNotes, eraseNotes, moveNotes, noteDragFloor, resizeNotes, setVelocity, splitNotes, transposeNotes } from '../../song/ops';
import { copySelection, cutSelection, paste } from '../../song/editingActions';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { useTrackLaneViewStore, type PitchRange } from '../../store/trackLaneViewStore';
import { registerTimelineFrameWriter } from '../Arrangement/sharedAnimationFrame';
import { abortOwnedPointerGestures, ownPointerGesture } from '../Arrangement/pointerGestureLifetime';
import { CLIP_NAME_HEIGHT } from '../Arrangement/geometry';
import { applyPianoRollQuantize, auditionPianoRollNote, cancelPianoRollAuditions, toggleStepEntry } from './actions';
import { capture, dragEdit } from './dragEdit';
import { isBlackPitch, noteForce, noteInSong, pitchesShown, pitchName, resizeEdge, showPitches } from './geometry';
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
}

interface Box { x: number; y: number; width: number; height: number }

const boxBetween = (a: { x: number; y: number }, b: { x: number; y: number }): Box => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) });

export interface PianoRollProps {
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
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const [marquee, setMarquee] = useState<Box | null>(null);
    /** The note a press would draw. */
    const [ghost, setGhost] = useState<{ tick: number; endTick: number; pitch: number } | null>(null);
    /** The one note Tab lands on: every note is a button, and the clip is one stop. */
    const [walkedTo, setWalkedTo] = useState<string | null>(null);

    const ppq = arrangement.ppq ?? 960;
    const ticksPerBar = ppq * (arrangement.timeSignature?.[0] ?? 4);
    const shift = clip.startTick - (clip.sourceStart ?? 0);
    const clipEnd = clip.startTick + clip.lengthTick;
    const strip = Math.max(0, height - top - row * (pitches.hi - pitches.lo + 1));
    const thick = Math.max(2, row - 1);
    const selected = useMemo(() => new Set(selectedIds), [selectedIds]);

    const drawn = useMemo(() => source.notes.flatMap((note): Drawn[] => {
        const seen = note.id ? noteInSong(note, clip) : null;
        if (!seen) return [];
        const width = Math.max(2, (seen.endTick - seen.tick) * pxPerTick);
        return [{ note: note as Drawn['note'], ...seen, left: (seen.tick - clip.startTick) * pxPerTick, top: (pitches.hi - note.pitch) * row + (row - thick) / 2, width }];
    }), [source.notes, clip, pxPerTick, pitches.hi, row, thick]);
    const shown = drawn.filter((item) => item.tick < visibleEndTick && item.endTick > visibleStartTick && item.note.pitch > pitches.lo - 1 && item.note.pitch < pitches.hi + 1);

    // ── Where a hand is ─────────────────────────────────────────────────────
    const grid = gridTicks(gridUnit, ppq, ticksPerBar, pxPerTick);
    const cell = grid ?? ppq / 4;
    const placeOf = (event: Pick<PointerEvent, 'clientX' | 'clientY'>) => {
        const box = fieldRef.current!.getBoundingClientRect();
        return { x: event.clientX - box.left, y: event.clientY - box.top };
    };
    const tickOf = (x: number) => Math.max(clip.startTick, Math.min(clipEnd, clip.startTick + x / pxPerTick));
    const pitchOf = (y: number) => Math.max(0, Math.min(127, Math.ceil(pitches.hi - y / row)));
    const snap = (tick: number, without: ReadonlySet<string> | null = null, invert = false) => {
        const anchors = [clip.startTick, clipEnd, ...drawn.filter((item) => !without?.has(item.note.id)).flatMap((item) => [item.tick, item.endTick])];
        const result = snapTimeline({ rawTick: tick, gridUnitTicks: grid, anchorTicks: anchors, pxPerTick, mode: snapMode, invert });
        useEditingContextStore.getState().setSnapIndicatorTick(result.indicatorTick);
        return Math.round(result.tick);
    };
    /** The square of the grid under the hand. */
    const cellOf = ({ x, y }: { x: number; y: number }) => {
        const tick = tickOf(x);
        const from = snapMode === 'magnetic' && grid ? Math.max(clip.startTick, Math.round(Math.floor(tick / grid) * grid)) : Math.round(tick);
        return { tick: from, endTick: Math.min(clipEnd, Math.round(from + cell)), pitch: pitchOf(y) };
    };

    // ── What it does ────────────────────────────────────────────────────────
    const store = () => useArrangementStore.getState();
    const choose = (noteIds: string[]) => useEditingContextStore.getState().setSelection('arrangement', { noteIds });
    const voice = useRef<{ pitch: number; token: number } | null>(null);
    const quiet = () => {
        if (voice.current) auditionPianoRollNote(track.ref, voice.current.pitch, 0, 'off', voice.current.token);
        voice.current = null;
    };
    const sound = (pitch: number, velocity = 96) => {
        if (voice.current?.pitch === pitch) return;
        quiet();
        const token = auditionPianoRollNote(track.ref, pitch, velocity, 'on');
        if (token !== null) voice.current = { pitch, token };
    };
    const soundBriefly = (pitch: number, velocity?: number) => { sound(pitch, velocity); window.setTimeout(quiet, 140); };

    const draw = ({ tick, endTick, pitch }: { tick: number; endTick: number; pitch: number }) => {
        const song = store().arrangement;
        if (!song || endTick <= tick) return;
        const there = source.notes.find((note) => note.pitch === pitch && note.tick === tick - shift);
        if (there?.id) return choose([there.id]);
        // On a kit a note is a hit, however long the square is.
        const durTick = drums ? Math.min(endTick - tick, ppq / 4) : endTick - tick;
        const { drawVelocity, overlapPolicy } = useEditingContextStore.getState();
        const result = drawNotes(song, clip.id, [{ tick: tick - shift, durTick: Math.max(1, Math.round(durTick)), pitch, vel: drawVelocity }], store().mintId, overlapPolicy);
        store().apply(result.verbs);
        choose(result.selectedNoteIds ?? []);
        soundBriefly(pitch, drawVelocity);
    };
    const erase = (noteIds: readonly string[]) => {
        const song = store().arrangement;
        if (!song || !noteIds.length) return;
        store().apply(eraseNotes(song, { noteIds }).verbs);
        choose([]);
        announce(noteIds.length === 1 ? 'Note erased.' : `${noteIds.length} notes erased.`);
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
                    for (const item of drawn) if (x >= item.left && x <= item.left + item.width && y >= item.top && y <= item.top + thick) gone.add(item.note.id);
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
            const result = splitNotes(song, [item.note.id], Math.round(tick - shift), store().mintId, least);
            if (!result.verbs.length) continue;
            store().apply(result.verbs);
            choose(result.selectedNoteIds ?? []);
            announce('Note split.');
            break;
        }
        useEditingContextStore.getState().setSnapIndicatorTick(null);
    };

    /** Take a note: by its ends it gets longer or shorter, else it moves, and with Alt a copy does; Ctrl is free of the grid, as for clips. What is chosen goes along. */
    const take = (event: ReactPointerEvent, item: Drawn) => {
        const base = store().arrangement;
        if (!base) return;
        const { id } = item.note;
        const more = event.shiftKey;
        const was = selected.has(id);
        const ids = was ? selectedIds : more ? [...selectedIds, id] : [id];
        if (!was) choose(ids);
        sound(item.note.pitch, item.note.vel);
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
                const deltaPitch = Math.round((from.y - place.y) / row);
                sound(Math.max(0, Math.min(127, item.note.pitch + deltaPitch)), item.note.vel);
                if (!copying) return moveNotes(base, ids, deltaTick, deltaPitch).verbs;
                const made = copies ??= ids.map(() => store().mintId('note'));
                let next = 0;
                return copyNotes(base, ids, deltaTick, deltaPitch, () => made[next++]!).verbs;
            },
            end: ({ dragged, kept }) => {
                quiet();
                useEditingContextStore.getState().setSnapIndicatorTick(null);
                if (dragged && kept && copying && copies) choose(copies);
                else if (!dragged && kept && was) choose(more ? selectedIds.filter((other) => other !== id) : [id]);
            },
        });
    };

    /** Draw a note as long as the hand goes. */
    const pencil = (event: ReactPointerEvent) => {
        const start = cellOf(placeOf(event));
        let note = start;
        const release = ownPointerGesture(event.pointerId, {
            move: (native) => {
                const tick = snap(tickOf(placeOf(native).x));
                const end = Math.abs(native.clientX - event.clientX) < 3 ? start.endTick : tick;
                note = end < start.tick ? { ...start, tick: end } : { ...start, endTick: Math.max(start.tick + noteDragFloor(ppq), end) };
                setGhost(note);
            },
            commit: () => { finish(); draw(note); },
            abort: () => finish(),
        }, 'pianoroll');
        const finish = () => { release(); quiet(); setGhost(null); useEditingContextStore.getState().setSnapIndicatorTick(null); };
        capture(event);
        setGhost(note);
        sound(start.pitch);
    };

    /** Choose the notes under a frame, seen while it is drawn. */
    const frame = (event: ReactPointerEvent) => {
        const from = placeOf(event);
        const before = event.shiftKey ? selectedIds : [];
        const context = useEditingContextStore.getState();
        context.beginSelectionOp('arrangement');
        choose(before);
        const release = ownPointerGesture(event.pointerId, {
            move: (native) => {
                const box = boxBetween(from, placeOf(native));
                if (Math.hypot(box.width, box.height) < 3) return;
                setGhost(null);
                setMarquee(box);
                const under = drawn.filter((item) => item.left < box.x + box.width && item.left + item.width > box.x && item.top < box.y + box.height && item.top + thick > box.y);
                choose([...new Set([...before, ...under.map((item) => item.note.id)])]);
            },
            commit: () => { release(); setMarquee(null); context.commitSelectionOp('arrangement'); },
            abort: () => { release(); setMarquee(null); context.abortSelectionOp('arrangement'); },
        }, 'pianoroll');
        capture(event);
    };

    const pressNote = (event: ReactPointerEvent, item: Drawn) => {
        event.stopPropagation();
        if (event.button === 2 || (event.button === 0 && tool === 'erase')) rub(event);
        else if (event.button === 0 && tool === 'knife') cut(event, item);
        else if (event.button === 0) take(event, item);
    };
    const pressField = (event: ReactPointerEvent) => {
        event.stopPropagation();
        if (event.button === 2 || (event.button === 0 && tool === 'erase')) rub(event);
        else if (event.button === 0 && (tool === 'draw' || event.ctrlKey || event.metaKey)) pencil(event);
        else if (event.button === 0) frame(event);
    };
    const hover = (event: ReactPointerEvent) => {
        if (event.buttons || event.pointerType === 'touch') return;
        const over = (event.target as Element).closest('.piano-roll-note');
        const next = over || tool === 'erase' || tool === 'knife' ? null : cellOf(placeOf(event));
        if (next?.tick !== ghost?.tick || next?.pitch !== ghost?.pitch) setGhost(next);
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
        if (!event.altKey || event.ctrlKey || event.metaKey || !selectedIds.length) return wheelPitches(event, { pitches, row, top: fieldRef.current!.getBoundingClientRect().top, height: fieldRef.current!.clientHeight, drums });
        event.preventDefault();
        event.stopPropagation();
        turn.current ??= { gesture: store().beginGesture('Change how hard notes are played'), base: arrangement, amount: 0, timer: 0 };
        turn.current.amount += (event.shiftKey ? 10 : 1) * ((event.deltaY || event.deltaX) < 0 ? 1 : -1);
        store().previewGesture(setVelocity(turn.current.base, selectedIds, { mode: 'delta', amount: turn.current.amount }).verbs);
        window.clearTimeout(turn.current.timer);
        turn.current.timer = window.setTimeout(endTurn, 180);
    });

    // ── The keys ────────────────────────────────────────────────────────────
    const inOrder = [...drawn].sort((a, b) => a.tick - b.tick || b.note.pitch - a.note.pitch);
    const tabStop = [walkedTo, selectedIds[0]].find((id) => shown.some((item) => item.note.id === id)) ?? shown[0]?.note.id;
    /** With nothing chosen the arrows go from note to note. */
    const walk = (by: number) => {
        const from = inOrder.findIndex((item) => item.note.id === tabStop);
        const next = inOrder[Math.max(0, Math.min(inOrder.length - 1, from + by))];
        if (!next) return;
        const view = useEditingContextStore.getState();
        if (next.tick < visibleStartTick || next.tick >= visibleEndTick) view.setViewport('arrangement', { leftTick: Math.max(0, next.tick - (visibleEndTick - visibleStartTick) / 3) });
        useTrackLaneViewStore.getState().lookInside({ pitches: showPitches(pitches, next.note.pitch, next.note.pitch) });
        setWalkedTo(next.note.id);
        requestAnimationFrame(() => rootRef.current?.querySelector<HTMLElement>(`[data-note-id="${CSS.escape(next.note.id)}"]`)?.focus({ preventScroll: true }));
    };
    const chosen = drawn.filter((item) => selected.has(item.note.id));
    const edits: NoteEdits = {
        selectAll: () => choose(source.notes.flatMap((note) => (note.id ? [note.id] : []))),
        cut: () => cutSelection(),
        copy: () => copySelection(),
        paste: () => paste({ notes: true }),
        remove: () => erase(selectedIds),
        duplicate: () => {
            const song = store().arrangement;
            if (!song || !chosen.length) return;
            // Right behind itself, on the grid.
            const long = Math.max(...chosen.map((item) => item.endTick)) - Math.min(...chosen.map((item) => item.tick));
            const result = copyNotes(song, selectedIds, Math.max(1, Math.ceil(long / cell - 0.01) * cell), 0, store().mintId);
            store().apply(result.verbs);
            choose(result.selectedNoteIds ?? []);
        },
        nudge: (by) => {
            if (!chosen.length) return walk(Math.sign(by));
            store().apply(moveNotes(store().arrangement!, selectedIds, Math.round(by * cell) || Math.sign(by), 0).verbs);
        },
        transpose: (by) => {
            if (!chosen.length) return walk(-Math.sign(by));
            const { verbs } = transposeNotes(store().arrangement!, selectedIds, by);
            store().apply(verbs);
            if (verbs.length) soundBriefly(chosen[0]!.note.pitch + by, chosen[0]!.note.vel);
        },
        velocity: (by) => { if (chosen.length) store().apply(setVelocity(store().arrangement!, selectedIds, { mode: 'delta', amount: by }).verbs); },
        lengthen: (by) => { if (chosen.length) store().apply(chosen.map(({ note }) => ({ kind: 'editNote' as const, noteId: note.id, patch: { durTick: Math.max(1, Math.round(note.durTick + by * cell)) } }))); },
        quantize: () => applyPianoRollQuantize(selectedIds),
        step: (semitone) => {
            const { octave, positionTick, velocity } = stepEntry;
            const pitch = Math.max(0, Math.min(127, (octave + 1) * 12 + semitone));
            if (positionTick >= clipEnd) return;
            const song = store().arrangement!;
            const result = drawNotes(song, clip.id, [{ tick: Math.round(positionTick - shift), durTick: Math.round(Math.min(cell, clipEnd - positionTick)), pitch, vel: velocity }], store().mintId, useEditingContextStore.getState().overlapPolicy);
            store().apply(result.verbs);
            choose(result.selectedNoteIds ?? []);
            useEditingContextStore.getState().setStepEntry({ positionTick: positionTick + cell, pitch });
            soundBriefly(pitch, velocity);
        },
        rest: (by) => {
            // Back takes the note one just put in along.
            if (by < 0) erase(selectedIds);
            useEditingContextStore.getState().setStepEntry({ positionTick: Math.max(clip.startTick, Math.min(clipEnd, stepEntry.positionTick + by * cell)) });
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

    // Notes and their keys light up as they sound.
    const sounding = useRef(shown);
    useEffect(() => { sounding.current = shown; });
    useEffect(() => {
        if (!isPlaying) return;
        const root = rootRef.current;
        const lane = root?.closest('[data-track-id]');
        const mark = (tick: number) => {
            const now = sounding.current.filter((item) => item.tick <= tick && item.endTick > tick);
            const notes = new Set(now.map((item) => item.note.id));
            const keys = new Set(now.map((item) => String(item.note.pitch)));
            for (const element of root?.querySelectorAll<HTMLElement>('[data-note-id]') ?? []) element.classList.toggle('is-sounding', notes.has(element.dataset.noteId!));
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
            aria-label={`${clip.name ?? source.name}, ${source.notes.length === 1 ? 'one note' : `${source.notes.length} notes`}`}
            tabIndex={-1}
            inert={!active}
            data-tool={tool}
            data-keymap-surface="pianoroll"
            data-keymap-set-id={`pianoroll:${clip.id}`}
            onContextMenu={(event) => event.preventDefault()}
        >
            <header className="piano-roll__name" style={{ height: CLIP_NAME_HEIGHT }} onPointerDown={(event) => event.stopPropagation()}>
                <span>
                    {clip.name ?? source.name}
                    <Hint {...HINTS.leaveClip}><button type="button" aria-label="Out of the clip" onClick={() => useTrackLaneViewStore.getState().leaveClip()}><IconClose size={11} /></button></Hint>
                </span>
            </header>
            <div
                ref={fieldRef}
                className="piano-roll__field"
                style={{ top, bottom: strip }}
                onPointerDown={pressField}
                onPointerMove={hover}
                onPointerLeave={() => setGhost(null)}
                onDoubleClick={(event) => {
                    event.stopPropagation();
                    if (tool !== 'select') return;
                    const place = placeOf(event);
                    const under = drawn.find((item) => place.x >= item.left && place.x <= item.left + item.width && place.y >= item.top && place.y <= item.top + thick);
                    if (under) erase([under.note.id]);
                    else draw(cellOf(place));
                }}
            >
                {pitchesShown(pitches).map((pitch) => (isBlackPitch(pitch) || pitch % 12 === 0) && <i key={pitch} className={`piano-roll__row${isBlackPitch(pitch) ? ' is-black' : ' is-c'}`} style={{ top: (pitches.hi - pitch) * row, height: row }} />)}
                {ghost && <i className={`piano-roll-note piano-roll-note--draw${tool === 'draw' ? ' is-sure' : ''}`} style={{ left: (ghost.tick - clip.startTick) * pxPerTick, width: Math.max(2, (ghost.endTick - ghost.tick) * pxPerTick), top: (pitches.hi - ghost.pitch) * row + (row - thick) / 2, height: thick }} />}
                {shown.map((item) => (
                    <button
                        key={item.note.id}
                        type="button"
                        data-note-id={item.note.id}
                        className={`piano-roll-note${selected.has(item.note.id) ? ' is-selected' : ''}`}
                        style={{ left: item.left, top: item.top, width: item.width, height: thick, '--note-force': `${noteForce(item.note.vel) * 100}%` } as CSSProperties}
                        aria-label={pitchName(item.note.pitch)}
                        aria-pressed={selected.has(item.note.id)}
                        tabIndex={item.note.id === tabStop ? 0 : -1}
                        onFocus={() => setWalkedTo(item.note.id)}
                        onClick={(event) => { if (event.detail === 0) choose([item.note.id]); }}
                        onPointerDown={(event) => pressNote(event, item)}
                        onPointerMove={(event) => { if (!event.buttons) event.currentTarget.style.cursor = tool === 'select' && resizeEdge(placeOf(event).x - item.left, item.width) ? 'ew-resize' : ''; }}
                    />
                ))}
                {stepping && <i className="piano-roll__step" style={{ left: (stepEntry.positionTick - clip.startTick) * pxPerTick, top: (pitches.hi - stepEntry.pitch) * row, width: cell * pxPerTick, height: row }} />}
                {marquee && <i className="piano-roll__marquee" style={{ left: marquee.x, top: marquee.y, width: marquee.width, height: marquee.height }} />}
            </div>
            <VelocityStrip notes={shown.map((item) => ({ id: item.note.id, left: item.left, velocity: item.note.vel ?? 96 }))} selected={selected} height={strip} />
        </section>
    );
}
