/**
 * The mixer on the core: each track's gain, pan, mute and solo, and its meter.
 *
 * The song keeps the mix, beside the music: a `track` node of the song has
 * `gain` (linear, 0 to 4), `pan` (-1 to 1), `mute` and `solo`, so the mix
 * goes with the song, a render hears it, and the arrangement's verbs
 * (`setTrackGain`, `setTrackPan`, `setTrackMute`, `setTrackSolo`) edit it as
 * any other change of the song, one step of undo each.
 *
 * The patch applies it, on the canvas where it can be seen and changed. A
 * track's `timeline.track` node gives its place in the mix on three value
 * outputs, `gain`, `pan` and `muted` (1 while the song does not let it be
 * heard: muted, or another track soloed), and the track's sound goes through
 * its strip: an `audio.pan` and an `audio.out`, with `gain` wired into the
 * output's `volume`, `muted` into its `mute` and `pan` into the pan's `pan`.
 * The output's fader moves at a steady pace, so a change does not click,
 * and its `peak_left` and `peak_right` are the track's meter.
 *
 * Why not outputs of the track node itself: a track of notes is heard from
 * its instrument, after the track node, and the instrument's sound cannot
 * come back through the node that plays it (the patch has no loops). The
 * strip after the instrument mixes all of a track's sound, a release tail
 * and what is played in live too, as the old app's gain and pan stage did.
 *
 * Pure but for {@link attachCoreMixerLevels}, which watches the meters.
 */

import { songId, type SongNames } from './coreSongNotes';
import { splitRef, type CoreDoc } from './protocol';
import { TRACK_GAIN_MAX_DB, TRACK_GAIN_MIN_DB } from '../song/automation';
import type { Arrangement } from '../song/types';
import type { CoreSession } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import { setTimelineLevelSource, type TimelineLevelSource } from '../components/Arrangement/timelineSignalLevels';
import { useArrangementStore } from '../store/arrangementStore';

/** The kinds of a track's strip. */
export const STRIP_PAN_KIND = 'audio.pan';
export const STRIP_OUT_KIND = 'audio.out';
const TRACK_KIND = 'timeline.track';

/** The most a track's gain may be in the song: four times (+12 dB). */
export const TRACK_GAIN_MAX = 4;

/** The address of the whole patch's level among the timeline's levels. */
export const MASTER_LEVEL = '__master__';

/**
 * A track's gain in dB as the song keeps it: linear, from 0 to 4. The bottom
 * of the fader ({@link TRACK_GAIN_MIN_DB}) and below is silence.
 */
export function gainFromDb(db: number): number {
    if (!Number.isFinite(db) || db <= TRACK_GAIN_MIN_DB) return 0;
    return Math.min(TRACK_GAIN_MAX, 10 ** (Math.min(TRACK_GAIN_MAX_DB, db) / 20));
}

/** The dB a linear gain of the song shows as on the fader, to a hundredth: silence is the fader's bottom. */
export function dbFromGain(gain: number): number {
    if (!Number.isFinite(gain) || gain <= 0) return TRACK_GAIN_MIN_DB;
    const db = Math.round(2000 * Math.log10(gain)) / 100;
    return Math.max(TRACK_GAIN_MIN_DB, Math.min(TRACK_GAIN_MAX_DB, db));
}

/** A track's strip as the patch has it: the output and the pan its node's mix outputs lead to. */
export interface TrackStrip {
    out: string | null;
    pan: string | null;
}

/** The node an output of `node` leads to through `input` (by name), when it is of `kind`. */
function ledTo(patch: CoreDoc, from: string, input: string, kind: string): string | null {
    for (const [to, source] of patch.wires) {
        const [target, port] = splitRef(to);
        if (source === from && port === input && patch.nodes.get(target)?.kind === kind) return target;
    }
    return null;
}

/** Every output the track node `node`'s gain leads to: a track whose own recorded sound has a strip beside its instrument's has two. */
export function stripOutputs(patch: CoreDoc, node: string): string[] {
    const outs: string[] = [];
    for (const [to, source] of patch.wires) {
        const [target, port] = splitRef(to);
        if (source === `${node}.gain` && port === 'volume' && patch.nodes.get(target)?.kind === STRIP_OUT_KIND) outs.push(target);
    }
    return outs;
}

/** The strip of the track node `node`: what its `gain` and `pan` lead to. */
export function trackStrip(patch: CoreDoc, node: string): TrackStrip {
    return {
        out: ledTo(patch, `${node}.gain`, 'volume', STRIP_OUT_KIND),
        pan: ledTo(patch, `${node}.pan`, 'pan', STRIP_PAN_KIND),
    };
}

/** The sound outputs a track's sound starts from: the instrument its notes play, and its own recorded sound when that is wired. */
function soundStarts(patch: CoreDoc, node: string): string[] {
    const starts: string[] = [];
    for (const [to, from] of patch.wires) if (from === `${node}.notes`) starts.push(splitRef(to)[0]);
    if ([...patch.wires.values()].includes(`${node}.audio`)) starts.push(node);
    return starts;
}

/**
 * The `audio.out` a track's sound reaches first, following sound wires from
 * where it starts (its instrument, or its own sound), and the wire into that
 * output's `audio` it comes in on. Null when it reaches none.
 */
export function soundOut(patch: CoreDoc, node: string): string | null {
    const seen = new Set<string>();
    const queue = soundStarts(patch, node);
    while (queue.length) {
        const at = queue.shift()!;
        if (seen.has(at)) continue;
        seen.add(at);
        for (const [to, from] of patch.wires) {
            const [source, out] = splitRef(from);
            if (source !== at) continue;
            // From the track node, only its own sound; notes are where the instrument starts.
            if (at === node && out !== 'audio') continue;
            const [target, port] = splitRef(to);
            const kind = patch.nodes.get(target)?.kind;
            if (kind === STRIP_OUT_KIND && port === 'audio') return target;
            if (kind && kind !== TRACK_KIND) queue.push(target);
        }
    }
    return null;
}

function freeId(patch: CoreDoc, base: string, taken: Set<string>): string {
    let id = base;
    for (let n = 2; patch.nodes.has(id) || taken.has(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
}

/** What {@link stripLines} makes: the ops, and the volume an output held as a constant that the track's gain now takes over. */
export interface StripEdit {
    lines: string[];
    /** The `volume` the output was set to before the track's gain was wired in, when it was not 1. */
    carried?: number;
}

/**
 * The patch ops that give the track node `node` its strip, when it lacks
 * one: its `gain` and `muted` wired into the `volume` and `mute` of the
 * output its sound reaches, and its `pan` into an `audio.pan` just before
 * that output (the one there, or a new one put on the wire). What is there
 * is kept: an input wired from something else is left as it is. A track
 * whose sound reaches no output gets none. `taken` are ids claimed by other
 * ops of the same edit.
 */
export function stripLines(patch: CoreDoc, node: string, taken: Set<string> = new Set()): StripEdit {
    if (patch.nodes.get(node)?.kind !== TRACK_KIND) return { lines: [] };
    const strip = trackStrip(patch, node);
    const out = strip.out ?? soundOut(patch, node);
    if (!out) return { lines: [] };
    const lines: string[] = [];
    let carried: number | undefined;
    if (!strip.out && !patch.wires.has(`${out}.volume`)) {
        const held = Number(patch.nodes.get(out)?.sets.get('volume'));
        if (Number.isFinite(held) && held !== 1) carried = held;
        if (patch.nodes.get(out)?.sets.has('volume')) lines.push(`unset ${out}.volume`);
        lines.push(`wire ${node}.gain -> ${out}.volume`);
    }
    if (!patch.wires.has(`${out}.mute`)) lines.push(`wire ${node}.muted -> ${out}.mute`);
    if (!strip.pan) {
        const into = patch.wires.get(`${out}.audio`);
        const before = into ? splitRef(into)[0] : null;
        if (before && patch.nodes.get(before)?.kind === STRIP_PAN_KIND) {
            if (!patch.wires.has(`${before}.pan`)) lines.push(`wire ${node}.pan -> ${before}.pan`);
        } else if (into) {
            const pan = freeId(patch, `${node}-pan`, taken);
            lines.push(
                `node ${pan} ${STRIP_PAN_KIND}`,
                `unwire ${out}.audio`,
                `wire ${into} -> ${pan}.audio`,
                `wire ${pan}.audio -> ${out}.audio`,
                `wire ${node}.pan -> ${pan}.pan`,
            );
        }
    }
    return carried === undefined ? { lines } : { lines, carried };
}

/** The mix of a track as the arrangement holds it, as text: two that read the same are the same mix. */
export function mixKey(track: { gainDb?: number; pan?: number; mute?: boolean; solo?: boolean }): string {
    return `${track.gainDb ?? 0}|${track.pan ?? 0}|${track.mute ? 1 : 0}|${track.solo ? 1 : 0}`;
}

/**
 * The tracks whose strips a change of the arrangement from `before` to
 * `after` needs, by arrangement id: those whose mix changed, and all of them
 * when a solo did (a solo silences the others).
 */
export function mixChanged(before: Arrangement | null | undefined, after: Arrangement): string[] {
    const had = new Map((before?.tracks ?? []).map((track) => [track.id ?? track.ref, track]));
    const changed: string[] = [];
    let soloed = false;
    for (const track of after.tracks) {
        const id = track.id ?? track.ref;
        const old = had.get(id);
        if (!old) continue;
        if (mixKey(old) !== mixKey(track)) changed.push(id);
        if ((old.solo === true) !== (track.solo === true)) soloed = true;
    }
    return soloed ? after.tracks.map((track) => track.id ?? track.ref) : changed;
}

const MIX_FIELDS = new Set(['gainDb', 'pan']);

/**
 * Whether `after` differs from `before` only in the gain and pan of tracks:
 * what a fader or a pan being dragged changes, sent while it moves so that it
 * is heard as it moves.
 */
export function onlyLevelsMoved(before: Arrangement | null | undefined, after: Arrangement | null | undefined): boolean {
    if (!before || !after || before === after) return false;
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)]) as Set<keyof Arrangement>) {
        if (key !== 'tracks' && before[key] !== after[key]) return false;
    }
    if (before.tracks.length !== after.tracks.length) return false;
    let moved = false;
    for (let i = 0; i < after.tracks.length; i++) {
        const a = before.tracks[i]!;
        const b = after.tracks[i]!;
        if (a === b) continue;
        for (const key of new Set([...Object.keys(a), ...Object.keys(b)]) as Set<keyof typeof a>) {
            if (a[key] === b[key]) continue;
            if (!MIX_FIELDS.has(key)) return false;
            moved = true;
        }
    }
    return moved;
}

/**
 * The outputs each track's meter reads, by the ids the timeline's levels are
 * keyed by (a track's `ref`, the instrument it shows, and its own id), from
 * the patch: its strips' outputs, or the output its sound reaches. The
 * meter shows the loudest of them.
 */
export function meterOutputs(patch: CoreDoc, arr: Arrangement | null, names?: SongNames): Map<string, string[]> {
    const outs = new Map<string, string[]>();
    for (const track of arr?.tracks ?? []) {
        const id = track.id ?? track.ref;
        const node = songId(id, names);
        const strips = stripOutputs(patch, node);
        const found = strips.length ? strips : [soundOut(patch, node)].filter((out): out is string => out !== null);
        if (!found.length) continue;
        outs.set(track.ref, found);
        outs.set(id, found);
    }
    return outs;
}

/** Every `audio.out` at the top of the patch: what the master level is the loudest of. */
export function patchOutputs(patch: CoreDoc): string[] {
    return [...patch.nodes].filter(([, n]) => n.kind === STRIP_OUT_KIND).map(([id]) => id);
}

/**
 * Give the timeline's levels (the mixer's meters, the lanes' level beads and
 * the transport pill's master meter) from the engine: each `audio.out`'s
 * `peak_left` and `peak_right`, watched through the value hub, so they come
 * at most 30 times a second and only while something shows them. A level is
 * the louder side's peak, keyed by the output's id, by the ids of the tracks
 * whose sound it is, and as {@link MASTER_LEVEL} the loudest output's.
 * Returns the function that stops it.
 */
export function attachCoreMixerLevels(session: CoreSession): () => void {
    const source: TimelineLevelSource = (deliver) => {
        let watched: Array<() => void> = [];
        let outs: string[] = [];
        let byTrack = new Map<string, string[]>();
        let hub = useCoreRuntime.getState().hub;
        const peak = (out: string) => {
            const read = (side: string) => {
                const value = Number(hub?.get(`${out}.peak_${side}`));
                return Number.isFinite(value) ? value : 0;
            };
            return Math.max(read('left'), read('right'));
        };
        const give = () => {
            const levels = new Map<string, number>();
            let master = 0;
            for (const out of outs) {
                const level = peak(out);
                levels.set(out, level);
                master = Math.max(master, level);
            }
            for (const [id, found] of byTrack) levels.set(id, Math.max(0, ...found.map((out) => levels.get(out) ?? 0)));
            levels.set(MASTER_LEVEL, master);
            deliver(levels);
        };
        const watch = () => {
            hub = useCoreRuntime.getState().hub;
            const next = patchOutputs(session.patch);
            byTrack = meterOutputs(session.patch, useArrangementStore.getState().arrangement);
            if (next.join('\n') !== outs.join('\n') || !watched.length) {
                for (const off of watched) off();
                watched = [];
                outs = next;
                if (hub) {
                    for (const out of outs) for (const side of ['left', 'right']) watched.push(hub.subscribe(`${out}.peak_${side}`, give));
                }
            }
            give();
        };
        watch();
        const offs = [
            session.on('op', (op) => {
                if (op.op === 'node' || op.op === 'del' || op.op === 'kind' || op.op === 'wire' || op.op === 'unwire') watch();
            }),
            session.on('loaded', watch),
            useCoreRuntime.subscribe((state, before) => {
                if (state.hub !== before.hub) {
                    for (const off of watched) off();
                    watched = [];
                    watch();
                }
            }),
            useArrangementStore.subscribe((state, before) => {
                if (state.arrangement?.tracks !== before.arrangement?.tracks) {
                    byTrack = meterOutputs(session.patch, state.arrangement);
                }
            }),
        ];
        return () => {
            for (const off of offs) off();
            for (const off of watched) off();
            watched = [];
        };
    };
    setTimelineLevelSource(source);
    return () => setTimelineLevelSource(null);
}
