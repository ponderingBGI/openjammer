/**
 * "This" on the timeline: the clips and notes the person had chosen when they
 * asked, and one line of an edit that works on exactly those. The line says
 * what is done and not the notes, so a long take goes up an octave as fast as
 * a short riff, and nothing of how it was played is lost. The same line works on
 * bars it names itself: a chorus comes again, or goes up a step.
 */

import { stepInKey, type Key } from '../../music/key';
import type { ChosenInSong } from '../../song/chosen';
import { ticksPerMsAt } from '../../song/tempoMap';
import { heardOf, roundsOf, tickInSource } from '../../song/rounds';
import { loosened, swung } from '../../song/feel';
import { meterAt, barStart, barToTick, DEFAULT_PPQ, type Timebase } from '../../song/time';
import type { Arrangement, ArrangementClip, ArrangementNote, ArrangementTrack } from '../../song/types';
import type { Verb } from '../../song/verbs';

/** A place in the song. */
export interface Place {
    bar: number;
    beat: number;
}

export interface ChosenOp {
    op: 'chosen';
    /** This stretch, of these tracks or of all, in place of what is chosen. */
    bars?: { from: Place; to: Place; tracks: string[] };
    /** Taken away. */
    del?: true;
    /** Moved, or copied, to begin there: with no beat, in that bar at the place in the bar it has now. */
    to?: { bar: number; beat?: number; copy: boolean };
    semitones?: number;
    /** Up or down in the key of the song. */
    steps?: number;
    /** How hard: so much, or so much more. */
    vel?: { set: number } | { by: number };
    /** Onto a grid of so many beats. */
    snap?: number;
    /** Every second step of so many beats late: the first takes so much of the two. */
    swing?: { share: number; step: number };
    /** Off the beat by up to so many milliseconds, and as uneven in how hard. */
    loose?: number;
}

/** What is chosen of one clip: all of it, or some of its notes, each with its place in the song. */
export interface Held {
    track: ArrangementTrack;
    clip: ArrangementClip;
    whole: boolean;
    notes: { note: ArrangementNote; at: number; end: number }[];
}

/** So little before a line, in quarters, a hand is early: what sounds on past the line is meant for behind it. */
const EARLY = 1 / 8;
export const isEarly = (at: number, end: number, line: number, ppq: number): boolean => at < line && line - at <= ppq * EARLY && end - line > line - at;
/** Whether a note belongs to a stretch of the song: it begins there, or a little before, and not a little before what follows. */
export const isWithin = ({ at, end }: { at: number; end: number }, from: number, to: number, ppq: number): boolean => (at >= from || isEarly(at, end, from, ppq)) && at < to && !isEarly(at, end, to, ppq);

const CHANGES = '[copy <bar>] [move <bar>] [del] [+<semitones>] [+<n> steps] [!<how hard>] [snap <beats>] [swing <percent> [<beats>]] [loose <ms>]';
export const CHOSEN_LINE = `chosen ${CHANGES}`;
export const BARS_LINE = `bars <first bar> <last bar> [<track> ...] ${CHANGES}`;
export const STRETCH_LINE = `bars from <bar.beat> to <bar.beat> [<track> ...] ${CHANGES}`;

/** The clips of the song that hold what is chosen. A note of a loop is there once, where it is heard first; with `every`, and for a stretch of time, each time it is heard. */
export function heldOf(song: Arrangement, chosen: ChosenInSong, every = 'range' in chosen): Held[] {
    const held: Held[] = [];
    const seen = new Set<string>();
    const isRange = 'range' in chosen;
    const isClips = 'clipIds' in chosen;
    const isNotes = 'noteIds' in chosen;
    const ids = new Set(isNotes ? chosen.noteIds : isClips ? chosen.clipIds : chosen.range.trackIds);
    if (!ids.size) return held;
    const ppq = song.ppq ?? DEFAULT_PPQ;
    for (const track of song.tracks) {
        if (isRange && !ids.has(track.id ?? track.ref)) continue;
        for (const clip of track.clips) {
            const end = clip.startTick + clip.lengthTick;
            if (isClips && !ids.has(clip.id!)) continue;
            if (isRange && (clip.startTick >= chosen.range.toTick || end <= chosen.range.fromTick)) continue;
            const whole = isClips ? true : isRange && clip.startTick >= chosen.range.fromTick && end <= chosen.range.toTick;
            const source = song.sources?.[clip.sourceId];
            const notes: Held['notes'] = [];
            if (source?.kind === 'midi' && source.notes.length) {
                const rounds = roundsOf(clip);
                for (const note of source.notes) {
                    if (isNotes && !whole) {
                        if (!ids.has(note.id!) || seen.has(note.id!)) continue;
                    }
                    const heard = heardOf(note, clip, rounds);
                    let taken = 0;
                    for (const h of heard) {
                        if (h.tick !== note.tick + h.shift) continue;
                        if (!every && taken >= 1) break;
                        taken++;
                        const at = h.tick;
                        const noteEnd = h.endTick;
                        if (isRange) {
                            if (isWithin({ at, end: noteEnd }, chosen.range.fromTick, chosen.range.toTick, ppq)) {
                                notes.push({ note, at, end: noteEnd });
                            }
                        } else if (whole) {
                            notes.push({ note, at, end: noteEnd });
                        } else if (isNotes && !seen.has(note.id!)) {
                            seen.add(note.id!);
                            notes.push({ note, at, end: noteEnd });
                        }
                    }
                }
            }
            if (whole || notes.length) held.push({ track, clip, whole, notes });
        }
    }
    return held;
}

/** The tracks of which only some keys are meant, by their ids: the hat of a kit. */
export type Only = ReadonlyMap<string, ReadonlySet<number>>;

export interface PlannedChosen {
    verbs: Verb[];
    /** Notes to write on a track afterwards, at their places in the song. */
    written: { track: ArrangementTrack; notes: ArrangementNote[] }[];
}

const saidOf = ({ from, to }: { from: Place; to: Place }) => (from.beat === 1 && to.beat === 1 ? `in bars ${from.bar} to ${to.bar - 1}` : `from ${from.bar}.${from.beat} to ${to.bar}.${to.beat}`);

/** How far what begins at `first` goes. */
export const wayTo = (to: NonNullable<ChosenOp['to']>, first: number, tb: Timebase): number =>
    barToTick(tb, to.bar) + (to.beat === undefined ? first - barStart(tb, first) : (to.beat - 1) * meterAt(tb, barToTick(tb, to.bar)).ticksPerBeat) - first;

/** What the line comes to, or why it cannot be done. */
export function planChosen(song: Arrangement, chosen: ChosenInSong | undefined, op: ChosenOp, tb: Timebase, mint: (prefix: string) => string, { key = null, only = new Map() }: { key?: Key | null; only?: Only } = {}): PlannedChosen | { refused: string } {
    if (!chosen) return { refused: 'nothing is chosen on the timeline: use the lines that name a track' };
    if (op.steps && !key) return { refused: 'steps are those of a key, and the song has none yet: write one first, key D minor' };
    // Of a track with only some of its keys meant, a clip is not whole when it goes somewhere or is taken away.
    const held = heldOf(song, chosen).flatMap((one) => {
        const keys = only.get(one.track.id ?? one.track.ref);
        if (!keys) return [{ ...one, others: [] }];
        const notes = one.notes.filter(({ note }) => keys.has(note.pitch));
        return notes.length ? [{ ...one, notes, whole: one.whole && !op.to && !op.del, others: one.notes.filter((other) => !notes.includes(other)) }] : [];
    });
    if (!held.length) return { refused: op.bars ? `there is nothing ${saidOf(op.bars)} of ${op.bars.tracks.join(', ') || 'any track'}` : 'what they had chosen on the timeline is not there any more' };
    const plan: PlannedChosen = { verbs: [], written: [] };
    const { to, semitones = 0, steps = 0, vel, snap, swing, loose = 0 } = op;
    const moved = (pitch: number) => (steps ? stepInKey(pitch, steps, key!) : pitch) + semitones;
    const timed = Boolean(swing || loose);
    const played = semitones !== 0 || steps !== 0 || vel !== undefined || snap !== undefined || timed;
    // A stretch of time begins where it was drawn, also when its first bar is a rest.
    const first = 'range' in chosen ? chosen.range.fromTick : Math.min(...held.map(({ whole, clip, notes }) => (whole ? clip.startTick : Math.min(...notes.map(({ at }) => at)))));
    const by = to ? wayTo(to, first, tb) : 0;
    const { ticksPerBeat } = meterAt(tb, first);
    const grid = snap === undefined ? 0 : snap * ticksPerBeat;
    const swings = (tick: number) => (swing ? swung(tick, swing.step * ticksPerBeat, swing.share) : tick);
    const drift = loose * ticksPerMsAt(song, first);

    for (const { track, clip, whole, notes, others } of held) {
        const copy = to?.copy ?? false;
        const called = `the clip ${clip.name ?? `on ${track.name ?? track.ref}`}`;
        if (clip.locked && !copy) return { refused: `${called} is locked: they can unlock it, or it can be copied` };
        const source = song.sources?.[clip.sourceId];
        if (source?.kind !== 'midi' && played) return { refused: `${called} is a recording and has no notes to change` };
        if (notes.some(({ note }) => moved(note.pitch) < 0 || moved(note.pitch) > 127)) return { refused: 'that is past the last key there is' };
        if (op.del) {
            if (whole) plan.verbs.push({ kind: 'removeClip', clipId: clip.id! });
            else plan.verbs.push(...notes.map(({ note }): Verb => ({ kind: 'removeNote', noteId: note.id! })));
            continue;
        }
        /** As it is played afterwards, at its place in the song. */
        const placed = notes.map(({ note, at }) => {
            const straight = grid ? Math.round(Math.round((at + by) / grid) * grid) : at + by;
            // A length that swing had stretched is a whole step again before it swings anew.
            const steps = grid ? Math.round(note.durTick / grid) * grid : 0;
            const long = swing && steps && Math.abs(note.durTick - steps) <= grid * 0.35 ? steps : note.durTick;
            const [from, end] = [swings(straight), swings(straight + long)];
            const hard = !vel ? note.vel : 'set' in vel ? vel.set : (note.vel ?? 96) + vel.by;
            return {
                note,
                at: from,
                durTick: timed ? end - from : note.durTick,
                pitch: moved(note.pitch),
                vel: hard === undefined ? hard : Math.max(1, Math.min(127, Math.round(hard))),
            };
        });
        const after = loose ? loosened(placed, { ticks: drift, hard: Math.min(loose, 30), from: clip.startTick + by }) : placed;
        if (!whole && to) {
            if (!copy) plan.verbs.push(...notes.map(({ note }): Verb => ({ kind: 'removeNote', noteId: note.id! })));
            plan.written.push({ track, notes: after.map(({ at, durTick, pitch, vel: hard }) => ({ tick: Math.max(0, at), durTick, pitch, vel: hard })) });
            continue;
        }
        const startTick = Math.max(0, clip.startTick + by);
        const shared = song.tracks.some((other) => other.clips.some((one) => one !== clip && one.sourceId === clip.sourceId));
        // A clip that others play the notes of gets notes of its own, or theirs would change with it.
        if (whole && source?.kind === 'midi' && (copy || (played && shared))) {
            const sourceId = mint('src:midi');
            const own = [...after, ...others.map(({ note, at }) => ({ ...note, note, at: at + by }))].map(({ note, at, durTick, pitch, vel: hard }) => ({ ...note, id: mint('note'), tick: Math.max(0, at - startTick), durTick, pitch, vel: hard }));
            if (!copy) plan.verbs.push({ kind: 'removeClip', clipId: clip.id! });
            plan.verbs.push({
                kind: 'compound',
                verbs: [
                    { kind: 'addSource', source: { ...source, id: sourceId, notes: own, lengthTick: clip.lengthTick } },
                    { kind: 'addClip', trackId: track.id ?? track.ref, clip: { ...structuredClone(clip), id: mint('clip'), sourceId, sourceStart: 0, into: undefined, startTick } },
                ],
            });
            continue;
        }
        if (copy) {
            plan.verbs.push({ kind: 'addClip', trackId: track.id ?? track.ref, clip: { ...structuredClone(clip), id: mint('clip'), startTick } });
            continue;
        }
        if (played) {
            const there = { ...clip, startTick };
            plan.verbs.push(...after.map(({ note, at, durTick, pitch, vel: hard }): Verb => ({ kind: 'editNote', noteId: note.id!, patch: { tick: Math.max(0, tickInSource(there, at)), pitch, ...(hard === undefined ? {} : { vel: hard }), ...(timed ? { durTick } : {}) } })));
        }
        if (whole && by) plan.verbs.push({ kind: 'moveClip', clipId: clip.id!, startTick });
    }
    return plan;
}
