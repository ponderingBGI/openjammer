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
 * An output that other sounds reach too (two tracks into an `audio.mix` and
 * one `audio.out`) is a bus, not the track's: there the strip goes on the
 * track's own sound before it joins the others, an `audio.pan` and an
 * `audio.gain` driven by the track node's `pan` and `level` (its gain, or 0
 * while it is not heard), set to glide (`glide=0.01`) as the output's fader
 * does.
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
import { holdOf } from './joins';
import { isKeptFree } from './keptFree';
import { mixesOf, wayTo } from './faderLast';
import { BESIDE, MASTER } from './master';
import { playedBy } from './passes';
import { splitRef, type CoreDoc, type Kind } from './protocol';
import type { Arrangement, ArrangementClip, ArrangementTrack } from '../song/types';
import type { CoreSession } from './CoreSession';
import { useCoreRuntime } from './coreRuntime';
import { setTimelineLevelSource, type TimelineLevelSource } from '../components/Arrangement/timelineSignalLevels';
import { useArrangementStore } from '../store/arrangementStore';
import { settledOps } from './settledOps';

/** The kinds of a track's strip. */
export const STRIP_PAN_KIND = 'audio.pan';
const STRIP_OUT_KIND = 'audio.out';
/** The gain stage of a strip on a track's own sound, before a bus other sounds share. */
export const STRIP_GAIN_KIND = 'audio.gain';
/** How long the gain stage takes from silence to full, in seconds: the pace of `audio.out`'s fader, so a change does not click. */
export const STRIP_GLIDE = 0.01;
const TRACK_KIND = 'timeline.track';

/**
 * The patch's wires read once, by where they come from, each in the patch's
 * order: what the meters ask of every track is looked up, not found by
 * reading every wire again (a hundred tracks, each reading seven hundred
 * wires a few times, on every op of the patch).
 */
interface Wires {
    /** By the output a wire comes from (`node.port`): the node and the input it goes into. */
    from: Map<string, Array<[target: string, port: string]>>;
    /** By the node a wire comes from: its output's name, and the node and the input it goes into. */
    out: Map<string, Array<[output: string, target: string, port: string]>>;
    /** By the node a wire enters: the source node and its output's name. */
    into: Map<string, Array<[source: string, output: string]>>;
}

function readWires(patch: CoreDoc): Wires {
    const from = new Map<string, Array<[string, string]>>();
    const out = new Map<string, Array<[string, string, string]>>();
    const into = new Map<string, Array<[string, string]>>();
    for (const [to, source] of patch.wires) {
        const [target, port] = splitRef(to);
        const [node, output] = splitRef(source);
        const one = from.get(source);
        if (one) one.push([target, port]);
        else from.set(source, [[target, port]]);
        const all = out.get(node);
        if (all) all.push([output, target, port]);
        else out.set(node, [[output, target, port]]);
        const incoming = into.get(target);
        if (incoming) incoming.push([node, output]);
        else into.set(target, [[node, output]]);
    }
    return { from, out, into };
}

/** The node an output `from` leads to through `input` (by name), when it is of `kind`. */
function ledTo(patch: CoreDoc, wires: Wires, from: string, input: string, kind: string): string | null {
    for (const [target, port] of wires.from.get(from) ?? []) {
        if (port === input && patch.nodes.get(target)?.kind === kind) return target;
    }
    return null;
}

function stripOutputsIn(patch: CoreDoc, wires: Wires, node: string): string[] {
    return (wires.from.get(`${node}.gain`) ?? []).filter(([target, port]) => port === 'volume' && patch.nodes.get(target)?.kind === STRIP_OUT_KIND).map(([target]) => target);
}

/** The sound outputs a track's sound starts from: the instrument its notes play, and its own recorded sound when that is wired. */
function soundStarts(patch: CoreDoc, node: string, wires: Wires = readWires(patch)): string[] {
    const starts = playedBy((from) => wires.out.get(from) ?? [], node);
    if (wires.from.has(`${node}.audio`)) starts.push(node);
    return starts;
}

/**
 * Whether the wire from `from` carries sound: its output is a stream, as the
 * engine's kinds say. A kind the page does not know yet is taken to.
 */
function carriesSound(patch: CoreDoc, from: string, kinds?: ReadonlyMap<string, Kind>): boolean {
    const [source, port] = splitRef(from);
    return outputCarriesSound(patch, source, port, kinds);
}

/** {@link carriesSound}, for the output `port` of the node `source`. */
export function outputCarriesSound(patch: CoreDoc, source: string, port: string, kinds?: ReadonlyMap<string, Kind>): boolean {
    const kind = patch.nodes.get(source)?.kind;
    if (kind === TRACK_KIND) return port === 'audio';
    const spec = kind ? kinds?.get(kind) : undefined;
    const out = spec?.out.find((item) => item.name === port);
    return out ? out.flow === 'stream' : true;
}

/** Every node a track's sound passes through, from where it starts, along wires that carry sound. */
function soundPath(patch: CoreDoc, node: string, kinds?: ReadonlyMap<string, Kind>, wires: Wires = readWires(patch)): Set<string> {
    const seen = new Set<string>();
    const queue = soundStarts(patch, node, wires);
    for (let head = 0; head < queue.length; head++) {
        const at = queue[head]!;
        if (seen.has(at)) continue;
        seen.add(at);
        const edges = wires.out.get(at);
        if (!edges) continue;
        for (let i = 0; i < edges.length; i++) {
            const [output, target] = edges[i]!;
            if (!outputCarriesSound(patch, at, output, kinds)) continue;
            const kind = patch.nodes.get(target)?.kind;
            if (kind && kind !== TRACK_KIND && !seen.has(target)) queue.push(target);
        }
    }
    return seen;
}

/** Whether the sound of `node` reaches one of `targets`, through the nodes on its way, tracks too. */
export function soundReaches(patch: CoreDoc, node: string, targets: ReadonlySet<string>, kinds?: ReadonlyMap<string, Kind>): boolean {
    const wires = readWires(patch);
    const seen = new Set([node]);
    for (const at of seen) {
        if (targets.has(at)) return true;
        for (const [output, target] of wires.out.get(at) ?? []) if (outputCarriesSound(patch, at, output, kinds)) seen.add(target);
    }
    return false;
}

/** Whether another track plays `start`, where the track node `node`'s sound starts (an instrument both play, through a merge of notes or not). */
function startShared(patch: CoreDoc, node: string, start: string, wires: Wires = readWires(patch)): boolean {
    if (start === node) return false;
    // Walk backwards from `start` to find any other track node that reaches it, avoiding O(tracks * wires).
    const seen = new Set<string>([start]);
    const queue = [start];
    for (let head = 0; head < queue.length; head++) {
        const at = queue[head]!;
        const incoming = wires.into.get(at);
        if (!incoming) continue;
        for (let i = 0; i < incoming.length; i++) {
            const source = incoming[i]![0];
            if (seen.has(source)) continue;
            const kind = patch.nodes.get(source)?.kind;
            if (kind === TRACK_KIND) {
                if (source !== node) return true;
                continue;
            }
            seen.add(source);
            queue.push(source);
        }
    }
    return false;
}

/** The `audio.out` the sound from `starts` reaches first, following the wires that carry sound. Null when it reaches none. */
export function soundOutFrom(
    patch: CoreDoc,
    starts: readonly string[],
    kinds?: ReadonlyMap<string, Kind>,
    wires: Wires = readWires(patch),
    singleMemo?: Map<string, string | null>,
): string | null {
    const seen = new Set<string>();
    const queue = [...starts];
    const singleChain = singleMemo && starts.length === 1 ? [starts[0]!] : null;
    let chainValid = singleChain !== null;
    for (let head = 0; head < queue.length; head++) {
        const at = queue[head]!;
        if (seen.has(at)) continue;
        seen.add(at);
        if (singleMemo && queue.length - head === 1 && singleMemo.has(at)) {
            const hit = singleMemo.get(at)!;
            if (chainValid && singleChain) for (let i = 0; i < singleChain.length; i++) singleMemo.set(singleChain[i]!, hit);
            return hit;
        }
        const edges = wires.out.get(at);
        if (!edges) continue;
        let soundTargets = 0;
        for (let i = 0; i < edges.length; i++) {
            const [output, target, port] = edges[i]!;
            if (!outputCarriesSound(patch, at, output, kinds)) continue;
            const kind = patch.nodes.get(target)?.kind;
            if (kind === STRIP_OUT_KIND && port === 'audio') {
                if (chainValid && singleChain && soundTargets === 0) {
                    for (let j = 0; j < singleChain.length; j++) singleMemo!.set(singleChain[j]!, target);
                }
                return target;
            }
            // What is only compared with is no part of the sound.
            if (kind === MASTER && port === BESIDE) continue;
            if (kind && kind !== TRACK_KIND && !seen.has(target)) {
                soundTargets++;
                queue.push(target);
                if (chainValid && singleChain) {
                    if (soundTargets === 1 && queue.length === head + 2) singleChain.push(target);
                    else chainValid = false;
                }
            }
        }
    }
    if (chainValid && singleChain) for (let i = 0; i < singleChain.length; i++) singleMemo!.set(singleChain[i]!, null);
    return null;
}

/**
 * Whether the output `out` hears more than the track node `node`'s own
 * sound: something that sound does not pass through feeds it (another
 * track's instrument into a mix, an oscillator), or another track plays the
 * same instrument. Then it is a bus, and the track's strip goes before it.
 */
export function sharedOut(patch: CoreDoc, node: string, out: string, kinds?: ReadonlyMap<string, Kind>, wires: Wires = readWires(patch)): boolean {
    const startList = soundStarts(patch, node, wires);
    // Another track plays an instrument whose sound comes here.
    if (startList.some((start) => startShared(patch, node, start, wires) && soundOutFrom(patch, [start], kinds, wires) === out)) return true;
    const own = soundPath(patch, node, kinds, wires);
    const starts = new Set(startList);
    // What feeds the output, back along the wires that carry sound.
    const seen = new Set<string>();
    const queue = [out];
    for (let head = 0; head < queue.length; head++) {
        const at = queue[head]!;
        if (seen.has(at)) continue;
        seen.add(at);
        if (at !== out && !own.has(at)) return true;
        // Behind the master nothing is one track's.
        if (patch.nodes.get(at)?.kind === MASTER) return true;
        if (at !== out && starts.has(at)) continue;
        const incoming = wires.into.get(at);
        if (!incoming) continue;
        for (let i = 0; i < incoming.length; i++) {
            const [source, output] = incoming[i]!;
            if (!outputCarriesSound(patch, source, output, kinds)) continue;
            if (!seen.has(source)) queue.push(source);
        }
    }
    return false;
}

function freeId(patch: CoreDoc, base: string, taken: Set<string>): string {
    let id = base;
    for (let n = 2; patch.nodes.has(id) || taken.has(id) || isKeptFree(id); n++) id = `${base}-${n}`;
    taken.add(id);
    return id;
}

/** What {@link stripLines} makes: the ops, and the volume an output held as a constant that the track's gain now takes over. */
interface StripEdit {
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
 * whose sound reaches no output gets none. An output other sounds reach too
 * is a bus (see {@link sharedOut}): then the strip is an `audio.pan` and an
 * `audio.gain` on the track's own sound where it starts, driven by the
 * node's `pan` and `level`, and the bus is left as it is. A track that plays
 * an instrument another track plays too gets none: its sound is not its
 * own to set apart. `taken` are ids claimed by other ops of the same edit;
 * `kinds` say which wires carry sound.
 */
export function stripLines(patch: CoreDoc, node: string, taken: Set<string> = new Set(), kinds?: ReadonlyMap<string, Kind>): StripEdit {
    if (patch.nodes.get(node)?.kind !== TRACK_KIND) return { lines: [] };
    const wires = readWires(patch);
    const lines: string[] = [];
    let carried: number | undefined;
    const done = new Set<string>();
    // Each place its sound starts on its own: an instrument into one output
    // and its recorded sound into another are two paths, and both follow it.
    for (const start of soundStarts(patch, node, wires)) {
        if (startShared(patch, node, start, wires) || busStripped(patch, node, start, kinds)) continue;
        const out = soundOutFrom(patch, [start], kinds, wires);
        if (!out || done.has(out)) continue;
        const volume = holdOf(patch, `${out}.volume`);
        const mine = patch.wires.get(volume) === `${node}.gain`;
        if (!mine && sharedOut(patch, node, out, kinds, wires)) {
            lines.push(...busLines(patch, node, start, taken, kinds));
            continue;
        }
        done.add(out);
        if (!patch.wires.has(volume)) {
            const held = Number(patch.nodes.get(out)?.sets.get('volume'));
            if (carried === undefined && Number.isFinite(held) && held !== 1) carried = held;
            if (patch.nodes.get(out)?.sets.has('volume')) lines.push(`unset ${out}.volume`);
            lines.push(`wire ${node}.gain -> ${volume}`);
        }
        if (!patch.wires.has(`${out}.mute`)) lines.push(`wire ${node}.muted -> ${out}.mute`);
        const into = patch.wires.get(`${out}.audio`);
        const before = into ? splitRef(into)[0] : null;
        if (before && patch.nodes.get(before)?.kind === STRIP_PAN_KIND) {
            if (!patch.wires.has(`${before}.pan`)) lines.push(`wire ${node}.pan -> ${before}.pan`);
        } else if (into) {
            const pan = freeId(patch, `${node}-pan`, taken);
            lines.push(
                `node ${pan} ${STRIP_PAN_KIND}`,
                `wire ${into} -> ${pan}.audio`,
                `wire ${node}.pan -> ${pan}.pan`,
                `unwire ${out}.audio`,
                `wire ${pan}.audio -> ${out}.audio`,
            );
        }
    }
    return carried === undefined ? { lines } : { lines, carried };
}

/** Whether the sound from `start` already goes through a strip of `node`'s own before a bus, behind its effects. */
function busStripped(patch: CoreDoc, node: string, start: string, kinds?: ReadonlyMap<string, Kind>): boolean {
    return mixesOf(patch, node).some((mix) => wayTo(patch, kinds ?? new Map(), mix).includes(start));
}

/**
 * A strip on the track's own sound, for a track whose output is a bus: for
 * each sound output of `start`, where its sound starts, an `audio.pan` and
 * an `audio.gain` put between it and everything it fed. The strip is whole
 * before a cable moves over to it, so a sound that is held goes on.
 */
export function busLines(patch: CoreDoc, node: string, start: string, taken: Set<string>, kinds?: ReadonlyMap<string, Kind>): string[] {
    // Each sound output of the start, with the inputs it feeds.
    const fed = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        if (splitRef(from)[0] !== start || !carriesSound(patch, from, kinds)) continue;
        fed.set(from, [...(fed.get(from) ?? []), to]);
    }
    const lines: string[] = [];
    for (const [from, targets] of fed) {
        const { after, lines: strip } = mixLines(patch, node, from, taken);
        lines.push(...strip, ...targets.flatMap((to) => [`unwire ${to}`, `wire ${after} -> ${to}`]));
    }
    return lines;
}

/** The mix of the track node `node` on the sound `from`: a pan and a gain the node drives. What comes `after` it is heard at the track's level. */
export function mixLines(patch: CoreDoc, node: string, from: string, taken: Set<string>): { after: string; lines: string[] } {
    const pan = freeId(patch, `${node}-pan`, taken);
    const gain = freeId(patch, `${node}-gain`, taken);
    return {
        after: `${gain}.audio`,
        lines: [
            `node ${pan} ${STRIP_PAN_KIND}`,
            `node ${gain} ${STRIP_GAIN_KIND} glide=${STRIP_GLIDE}`,
            `wire ${from} -> ${pan}.audio`,
            `wire ${pan}.audio -> ${gain}.audio`,
            `wire ${node}.pan -> ${pan}.pan`,
            `wire ${node}.level -> ${gain}.gain`,
        ],
    };
}

/** The mix of a track as the arrangement holds it, as text: two that read the same are the same mix. */
function mixKey(track: { gainDb?: number; pan?: number; mute?: boolean; solo?: boolean }): string {
    return `${track.gainDb ?? 0}|${track.pan ?? 0}|${track.mute ? 1 : 0}|${track.solo ? 1 : 0}`;
}

/**
 * The tracks whose strips a change of the arrangement from `before` to
 * `after` needs, by arrangement id: those whose mix changed, and all of them
 * when which tracks are soloed changed (a solo silences the others), a
 * soloed track put back or taken away too.
 */
export function mixChanged(before: Arrangement | null | undefined, after: Arrangement): string[] {
    // A clip of notes is heard at its gain through its track's strip.
    const gains = ({ sources }: Arrangement, track: ArrangementTrack) => track.clips.flatMap((clip) => (clip.gain !== undefined && sources?.[clip.sourceId]?.kind === 'midi' ? [`${clip.id}:${clip.gain}`] : [])).sort().join();
    const had = new Map((before?.tracks ?? []).map((track) => [track.id ?? track.ref, track]));
    const changed: string[] = [];
    for (const track of after.tracks) {
        const id = track.id ?? track.ref;
        const old = had.get(id);
        if (old && (mixKey(old) !== mixKey(track) || (old.clips !== track.clips && gains(before!, old) !== gains(after, track)))) changed.push(id);
    }
    // Which tracks are soloed, across both: a soloed track put back (an undone
    // removal) or taken away changes what the others are heard at too.
    const soloed = (tracks: Arrangement['tracks']) => tracks.filter((track) => track.solo === true).map((track) => track.id ?? track.ref).sort().join('\n');
    if (soloed(before?.tracks ?? []) !== soloed(after.tracks)) return after.tracks.map((track) => track.id ?? track.ref);
    return changed;
}

const MIX_FIELDS = new Set(['gainDb', 'pan', 'automation']);

/** Whether the clips of a track are the same but for their gains. */
const onlyGainsMoved = (before: readonly ArrangementClip[], after: readonly ArrangementClip[]): boolean =>
    before.length === after.length && after.every((clip, i) => {
        const old = before[i]!;
        return clip === old || [...new Set([...Object.keys(old), ...Object.keys(clip)])].every((key) => key === 'gain' || old[key as keyof ArrangementClip] === clip[key as keyof ArrangementClip]);
    });

/**
 * Whether `after` differs from `before` only in the gain and pan of tracks, the
 * gain of clips and the lines that move dials: what a hand on a level, a dial or
 * a point of a line changes, sent while it moves so that it is heard as it moves.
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
            if (!MIX_FIELDS.has(key) && !(key === 'clips' && onlyGainsMoved(a.clips, b.clips))) return false;
            moved = true;
        }
    }
    return moved;
}

/** Whether what leaves `node` reaches an output with nothing else joining it on the way. */
function goesAlone(patch: CoreDoc, wires: Wires, node: string, kinds?: ReadonlyMap<string, Kind>): boolean {
    const joined = new Set<string>();
    for (let at = node; !joined.has(at);) {
        joined.add(at);
        const edges = wires.out.get(at);
        if (!edges || edges.length === 0) return false;
        let next: string | undefined;
        for (let i = 0; i < edges.length; i++) {
            const target = edges[i]![1];
            if (next === undefined) next = target;
            else if (next !== target) return false;
        }
        if (!next) return false;
        const incoming = wires.into.get(next);
        if (incoming) {
            for (let i = 0; i < incoming.length; i++) {
                const [source, output] = incoming[i]!;
                if (source !== at && outputCarriesSound(patch, source, output, kinds)) return false;
            }
        }
        if (patch.nodes.get(next)?.kind === STRIP_OUT_KIND) return true;
        at = next;
    }
    return false;
}

/**
 * The outputs each track's meter reads, by the ids the timeline's levels are
 * keyed by (a track's `ref`, the instrument it shows, and its own id), from
 * the patch: its strips' outputs, or the output its sound reaches, or the
 * stream (`<node>.audio`) at the end of a strip that goes on with others. The
 * meter shows the loudest of them.
 */
export function meterOutputs(patch: CoreDoc, arr: Arrangement | null, names?: SongNames, kinds?: ReadonlyMap<string, Kind>): Map<string, string[]> {
    const outs = new Map<string, string[]>();
    if (!arr?.tracks.length) return outs;
    const wires = readWires(patch);
    const singleMemo = new Map<string, string | null>();
    for (let i = 0; i < arr.tracks.length; i++) {
        const track = arr.tracks[i]!;
        const id = track.id ?? track.ref;
        const node = songId(id, names);
        if (track.aside) {
            const ref = [`${node}.audio`];
            outs.set(track.ref, ref);
            outs.set(id, ref);
            continue;
        }
        const strips = stripOutputsIn(patch, wires, node);
        // A strip before a bus has no output of its own to meter, and the bus is the others' too: its own end says what it gives.
        const stage = strips.length ? null : ledTo(patch, wires, `${node}.level`, 'gain', STRIP_GAIN_KIND);
        let found: string[];
        if (strips.length) {
            found = strips;
        } else if (stage && !goesAlone(patch, wires, stage, kinds)) {
            found = [`${stage}.audio`];
        } else {
            const out = soundOutFrom(patch, soundStarts(patch, node, wires), undefined, wires, singleMemo);
            found = out !== null ? [out] : [];
        }
        if (!found.length) continue;
        outs.set(track.ref, found);
        outs.set(id, found);
    }
    return outs;
}

/** Every `audio.out` at the top of the patch. */
function patchOutputs(patch: CoreDoc): string[] {
    const result: string[] = [];
    for (const [id, n] of patch.nodes) {
        if (n.kind === STRIP_OUT_KIND) result.push(id);
    }
    return result;
}

function sameTrackMeterKeys(a: readonly ArrangementTrack[] | undefined, b: readonly ArrangementTrack[] | undefined): boolean {
    if (a === b) return true;
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i]!;
        const y = b[i]!;
        if (x === y) continue;
        if (x.id !== y.id || x.ref !== y.ref || x.aside !== y.aside) return false;
    }
    return true;
}

/**
 * Give the timeline's levels (what runs along the heads of its lanes) from the
 * engine: each `audio.out`'s `peak_left` and `peak_right`, and the end of each
 * track's strip that goes on with others, watched through the value hub, so
 * they come at most 30 times a second and only while something shows them. A
 * level is the louder side's peak, keyed by the output's id and by the ids of
 * the tracks whose sound it is.
 * Returns the function that stops it.
 */
export function attachCoreMixerLevels(session: CoreSession): () => void {
    const source: TimelineLevelSource = (deliver) => {
        const watched = new Map<string, () => void>();
        let outEntries: Array<{ id: string; left: string; right: string }> = [];
        let streams: string[] = [];
        let byTrack = new Map<string, string[]>();
        let hub = useCoreRuntime.getState().hub;
        // A stream is said as its peak, and then its wave.
        const read = (ref: string) => parseFloat(hub?.get(ref) ?? '') || 0;
        const give = () => {
            const levels = new Map<string, number>();
            for (let i = 0; i < outEntries.length; i++) {
                const entry = outEntries[i]!;
                const l = read(entry.left);
                const r = read(entry.right);
                levels.set(entry.id, l > r ? l : r);
            }
            for (let i = 0; i < streams.length; i++) {
                const stream = streams[i]!;
                levels.set(stream, read(stream));
            }
            for (const [id, found] of byTrack) {
                let peak = 0;
                for (let i = 0; i < found.length; i++) {
                    const v = levels.get(found[i]!) ?? 0;
                    if (v > peak) peak = v;
                }
                levels.set(id, peak);
            }
            deliver(levels);
        };
        // The levels are given once for all the peaks one flush of values
        // changed: with a hundred outputs, giving them for each of their two
        // peaks read every output two hundred times a flush.
        let due = false;
        let stopped = false;
        const giveSoon = () => {
            if (due) return;
            due = true;
            queueMicrotask(() => {
                due = false;
                if (!stopped) give();
            });
        };
        const clearWatched = () => {
            for (const off of watched.values()) off();
            watched.clear();
        };
        const watch = () => {
            hub = useCoreRuntime.getState().hub;
            const nextOuts = patchOutputs(session.patch);
            byTrack = meterOutputs(session.patch, useArrangementStore.getState().arrangement, undefined, session.kinds);
            const streamSet = new Set<string>();
            for (const found of byTrack.values()) {
                for (let i = 0; i < found.length; i++) {
                    const ref = found[i]!;
                    if (ref.includes('.')) streamSet.add(ref);
                }
            }
            outEntries = nextOuts.map((id) => ({ id, left: `${id}.peak_left`, right: `${id}.peak_right` }));
            streams = [...streamSet];
            if (!hub) {
                clearWatched();
            } else {
                const wanted = new Set<string>();
                for (let i = 0; i < outEntries.length; i++) {
                    const entry = outEntries[i]!;
                    wanted.add(entry.left);
                    wanted.add(entry.right);
                }
                for (let i = 0; i < streams.length; i++) wanted.add(streams[i]!);
                for (const [ref, off] of watched) {
                    if (!wanted.has(ref)) {
                        off();
                        watched.delete(ref);
                    }
                }
                for (const ref of wanted) {
                    if (!watched.has(ref)) watched.set(ref, hub.subscribe(ref, giveSoon));
                }
            }
            give();
        };
        watch();
        // Which outputs there are and which tracks they meter are read again
        // once for the ops of an edit, not for each: a hundred tracks bound
        // are 1,101 ops, and each reading costs the tracks times the wires.
        const ops = settledOps(session, watch);
        const offs = [
            session.on('op', (op, _line, echoOfEdit) => {
                if (op.op === 'node' || op.op === 'del' || op.op === 'kind' || op.op === 'wire' || op.op === 'unwire') ops.op(echoOfEdit);
            }),
            ops.stop,
            session.on('loaded', watch),
            useCoreRuntime.subscribe((state, before) => {
                if (state.hub !== before.hub) {
                    clearWatched();
                    watch();
                }
            }),
            useArrangementStore.subscribe((state, before) => {
                // The engine says a level only when it changes: a track new to the map hears what is there now.
                if (!sameTrackMeterKeys(before.arrangement?.tracks, state.arrangement?.tracks)) watch();
            }),
        ];
        return () => {
            stopped = true;
            for (const off of offs) off();
            clearWatched();
        };
    };
    setTimelineLevelSource(source);
    return () => setTimelineLevelSource(null);
}
