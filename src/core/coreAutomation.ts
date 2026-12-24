/**
 * Automation on the core: the arrangement's lanes as the song's `automation`
 * nodes, and the parameters a lane of a track can move.
 *
 * The song holds a lane as `automation track="<track>" target="<target>"
 * state="Off" interp="Linear" points="<tick>:<value> ..."`, and the engine
 * plays it (`core/docs/timeline.md`, "Automation"). A lane's target is a number value
 * input of the patch, `node.port`, or its track's `gain` (in dB, as the old
 * app's lanes were) or `pan`.
 *
 * The arrangement keeps the lane as it always did (`ref`, `param`, `points`,
 * `state`, `interp`), so the lane view, the verbs, undo and the agent work as
 * before. On the core a lane of an input has `ref` = `node.port` and
 * `param` = 0; a lane of the track's gain or pan keeps the old address,
 * `<track ref>:output:gain` (or `:pan`), param 0.
 *
 * Pure: the patch, the kinds and what is inside them are handed in.
 */

import { outputStageRefs, trackOutputParams, type AddressableParam } from '../song/automation';
import type { Arrangement, ArrangementTrack, AutomationLane, AutomationPoint } from '../song/types';
import { isMappedOutput } from '../midi/controls';
import { kindParams } from './projection';
import { SEND_KIND, socketOf } from './joins';
import { LAMPS, LIGHT_SHOW } from './lamps';
import { formatNumber, quoteText, splitRef, type CoreDoc, type Kind, type KindPort } from './protocol';
import { songId, type SongNames } from './coreSongNotes';
import type { CoreInside } from './CoreSession';
import { isGroupKind } from './coreGroups';
import { faceInputs, groupDials } from './faceInputs';
import { SWAY_KIND } from './joins';
import { inputShown } from './shownInputs';

/** What a lane of the song moves, as its `target` says it. */
type LaneTarget = 'gain' | 'pan' | `${string}.${string}`;

const TRACK_KIND = 'timeline.track';
/** What has no dials of its own for a lane: a track has its lanes, the transport the tempo, and a device is where its hand is. */
const NO_DIALS: ReadonlySet<string> = new Set([TRACK_KIND, 'ctl.transport', 'midi.in', 'keys.in']);
const OUTPUT_GAIN = ':output:gain';
const OUTPUT_PAN = ':output:pan';

/** The song's target of an arrangement lane, or null when the lane names none the song can hold. */
export function laneTarget(lane: Pick<AutomationLane, 'ref' | 'param'>): LaneTarget | null {
    if (lane.ref.endsWith(OUTPUT_GAIN)) return 'gain';
    if (lane.ref.endsWith(OUTPUT_PAN)) return 'pan';
    try {
        const [node, port] = splitRef(lane.ref);
        return /^[A-Za-z0-9_.-]+$/.test(node) && /^[A-Za-z0-9_-]+$/.test(port) ? `${node}.${port}` : null;
    } catch {
        return null;
    }
}

/** The arrangement's address of a song lane's target on `track`. */
export function laneRef(target: string, track: Pick<ArrangementTrack, 'id' | 'ref'>): string {
    const refs = outputStageRefs(track);
    if (target === 'gain') return refs.gain;
    if (target === 'pan') return refs.pan;
    return target;
}

/** A lane's points as the song writes them: `<tick>:<value>` words, in the order of their ticks. */
export function writePoints(points: readonly AutomationPoint[]): string {
    return [...points]
        .filter((point) => Number.isFinite(point.tick) && Number.isFinite(point.value))
        .sort((a, b) => a.tick - b.tick)
        .map((point) => `${Math.max(0, Math.round(point.tick))}:${formatNumber(point.value)}`)
        .join(' ');
}

/** The furthest tick a point may be on, as the engine's song has it (`MAX_TICK` in `oj-timeline`). */
const MAX_POINT_TICK = 16_777_216;

/** A number as Rust's `str::parse` for a float reads one, without its words for the infinite and not-a-number. */
const RUST_FLOAT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * The points a song lane's `points` holds, read as the engine reads them
 * (`parse_points` in `oj-timeline`): `<tick>:<value>` words, a tick a whole
 * number from 0 to 2^24 and a value a finite 32-bit float, in any form a
 * Rust float takes (`960:0.5`, `0:1e+3`, `960.0:-.5`). Null when a word is
 * not one: the engine would not take the song, and the page must not show
 * the lane as one with fewer points, or write it back so.
 */
export function readPoints(text: string): AutomationPoint[] | null {
    const points: AutomationPoint[] = [];
    for (const word of text.split(/\s+/)) {
        if (!word) continue;
        const split = word.indexOf(':');
        if (split < 0) return null;
        const [at, value] = [word.slice(0, split), word.slice(split + 1)];
        if (!RUST_FLOAT.test(at) || !RUST_FLOAT.test(value)) return null;
        const tick = Number(at);
        const read = Math.fround(Number(value));
        if (!Number.isInteger(tick) || tick < 0 || tick > MAX_POINT_TICK || !Number.isFinite(read)) return null;
        points.push({ tick: tick === 0 ? 0 : tick, value: Number(value) });
    }
    return points.sort((a, b) => a.tick - b.tick);
}

/**
 * The song's inputs of an arrangement lane: its track, target, state
 * (`Off`, or nothing for `Play`), way between points (`Linear`, or nothing
 * for `Discrete`) and points. The states the old app reserved for writing
 * play as the old app kept them: Write as Off, Touch and Latch as Play. A
 * curve other than a straight line plays as steps, as it did in the old app.
 */
export function laneSets(lane: AutomationLane, trackName: string): Array<[string, string | null]> | null {
    const target = laneTarget(lane);
    if (!target) return null;
    const state = lane.state === 'Off' || lane.state === 'Write' ? '"Off"' : null;
    const interp = lane.interp === 'Linear' ? '"Linear"' : null;
    return [
        ['track', quoteText(trackName)],
        ['target', quoteText(target)],
        ['state', state],
        ['interp', interp],
        ['points', quoteText(writePoints(lane.points))],
    ];
}

/** Whether what is wired into an input leaves it to a lane too: a control of a device, whose hand has it while it moves (`part_hands` in `oj-timeline`), and what moves it around where it is (an output that says `as=offset`, such as that of `ctl.sway`), unless something that is no such control says where that is. As `lane_notes` in the engine has it. */
function leftToLane(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, ref: string): boolean {
    const [node, output] = splitRef(patch.wires.get(ref)!);
    const id = patch.nodes.get(node)?.kind;
    if (isMappedOutput(id, output)) return true;
    const kind = kinds.get(id ?? '');
    if (!kind?.out.find((port) => port.name === output)?.offset) return false;
    return kind.in.every((port) => {
        const by = port.own ? patch.wires.get(`${node}.${port.name}`) : undefined;
        if (by === undefined) return true;
        const [hand, control] = splitRef(by);
        return isMappedOutput(patch.nodes.get(hand)?.kind, control);
    });
}

/** Why a lane's target is not heard, or null when it is: a short word for the lane's pill, then after a colon the rest for its hover hint. */
export function laneTrouble(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, target: string): string | null {
    if (target === 'gain' || target === 'pan') return null;
    let node: string;
    let port: string;
    try {
        [node, port] = splitRef(target);
    } catch {
        return 'Unusable: this lane names no node.port';
    }
    const kind = kinds.get(patch.nodes.get(node)?.kind ?? '');
    const input = kind?.in.find((p) => p.name === port);
    if (!patch.nodes.has(node)) return 'Gone: its node is not in the patch';
    if (!input || input.flow !== 'value' || input.type !== 'number') return 'Unusable: this lane moves only a number value input';
    if (patch.wires.has(target) && !leftToLane(patch, kinds, target)) return 'Wired: the wire wins, so this lane is not heard';
    return null;
}

/** The node ids the sound of the track node `node` reaches through the patch's wires, the node itself left out. */
function downstream(patch: CoreDoc, node: string): string[] {
    const outgoing = new Map<string, string[]>();
    for (const [to, from] of patch.wires) {
        try {
            const a = splitRef(from)[0];
            const b = splitRef(to)[0];
            outgoing.set(a, [...(outgoing.get(a) ?? []), b]);
        } catch {
            // A wire the patch holds names node.port; anything else is no path.
        }
    }
    const seen = new Set<string>([node]);
    const queue = [node];
    const order: string[] = [];
    while (queue.length) {
        const at = queue.shift()!;
        for (const next of outgoing.get(at) ?? []) {
            if (seen.has(next)) continue;
            seen.add(next);
            order.push(next);
            queue.push(next);
        }
    }
    return order;
}

/** The node ids that turn dials of `nodes` through the patch's wires, and what turns dials of theirs: a slow wave, a fader between two moods. */
function turning(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, nodes: readonly string[]): string[] {
    const seen = new Set(nodes);
    const order = [...nodes];
    for (const id of order) {
        for (const port of kinds.get(patch.nodes.get(id)?.kind ?? '')?.in ?? []) {
            const from = port.flow === 'value' && port.type === 'number' ? patch.wires.get(`${id}.${port.name}`) : undefined;
            const by = from && splitRef(from)[0];
            if (!by || seen.has(by) || NO_DIALS.has(patch.nodes.get(by)?.kind ?? '')) continue;
            seen.add(by);
            order.push(by);
        }
    }
    return order.slice(nodes.length);
}

/** A value input of a node as a parameter a lane can move: `ref` = `node.port`, `id` = 0. */
function inputParam(patch: CoreDoc, node: string, kindId: string, kind: Kind | undefined, port: string, status?: string): AddressableParam {
    const spec = kind?.in.find((p) => p.name === port);
    const min = typeof spec?.min === 'number' ? spec.min : 0;
    const max = typeof spec?.max === 'number' && spec.max > min ? spec.max : min + 1;
    const fallback = typeof spec?.default === 'number' ? spec.default : min;
    const said = kind && kindParams(kind).find((param) => param.name === port);
    const param: AddressableParam = {
        ...said,
        ref: `${node}.${port}`,
        id: 0,
        name: port,
        min,
        max,
        default: Math.max(min, Math.min(max, fallback)),
        // A send stands in a cable, so it is told by where that leads.
        label: { group: kindId === SEND_KIND ? `to ${splitRef(socketOf(patch, `${node}.audio`))[0]}` : `${node} (${kindId})`, name: spec?.unit ? `${port} (${spec.unit})` : port },
    };
    if (status) param.status = status;
    return param;
}

/** Which number inputs of a kind a lane is offered: of one made of a patch the dials its card shows, of a group whose inside was not read yet all. */
function offered(kind: Kind, kinds: ReadonlyMap<string, Kind>, insides: ReadonlyMap<string, CoreInside>): (port: KindPort) => boolean {
    if (!kind.patch || (isGroupKind(kind) && !insides.has(kind.id))) return () => true;
    const dials = isGroupKind(kind) ? groupDials(kind, { kinds, insides }, {}) : faceInputs(kind);
    return (port) => dials.has(port.name);
}

/**
 * The parameters a lane of `track` can move on the core: the track's gain
 * (dB) and pan, then every number value input of the nodes its sound reaches
 * through the patch (its instrument and what follows it), in that order, that
 * nothing or only a device's control is wired to; of a kind made of a patch (a
 * recorded instrument, a group) the dials its card shows. Then those of what
 * turns their dials by a cable, where they say from where to where they go:
 * the rate of a slow wave, a fader between two moods. The target of a lane
 * the track has already is listed too, wherever it is, with why it is not
 * heard when it is not. `insides` are what is inside the groups, as far as it
 * was read.
 */
export function coreTrackParams(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, track: ArrangementTrack, names?: SongNames, insides: ReadonlyMap<string, CoreInside> = new Map()): AddressableParam[] {
    const params: AddressableParam[] = trackOutputParams(track);
    const node = songId(track.id ?? track.ref, names);
    const listed = new Set<string>();
    const reached = downstream(patch, node);
    const offer = (id: string, turns: boolean) => {
        const n = patch.nodes.get(id);
        // What swings a dial stands on its cable, unseen: its numbers are the swing's, and no card shows them.
        const kind = n && n.kind !== TRACK_KIND && n.kind !== SWAY_KIND ? kinds.get(n.kind) : undefined;
        if (!kind) return;
        const has = offered(kind, kinds, insides);
        for (const port of kind.in) {
            if (port.flow !== 'value' || port.type !== 'number' || port.from || !has(port)) continue;
            // Without ends of its own a number of a control may be anything: a line would hold it between two that are made up.
            if (turns && (port.min === undefined || port.max === undefined || !inputShown(kind.id, port.name, kind))) continue;
            const ref = `${id}.${port.name}`;
            if (patch.wires.has(ref) && !leftToLane(patch, kinds, ref)) continue;
            listed.add(ref);
            params.push(inputParam(patch, id, kind.id, kind, port.name));
        }
    };
    for (const id of reached) offer(id, false);
    for (const id of turning(patch, kinds, reached)) offer(id, true);
    // Light sounds through no track: every track has it.
    for (const [id, { kind }] of patch.nodes) if ((kind === LIGHT_SHOW || kind === LAMPS) && !reached.includes(id)) offer(id, false);
    for (const lane of track.automation ?? []) {
        const target = laneTarget(lane);
        if (!target || target === 'gain' || target === 'pan' || listed.has(target)) continue;
        listed.add(target);
        const [id, port] = splitRef(target);
        const kindId = patch.nodes.get(id)?.kind ?? '';
        params.push(inputParam(patch, id, kindId || 'gone', kinds.get(kindId), port, laneTrouble(patch, kinds, target) ?? undefined));
    }
    return params;
}

/** The lanes of the arrangement whose address of the track's gain or pan names another ref than the track's now: each with the ref it should have. */
export function laneRefsToFollow(arr: Arrangement): Map<string, string> {
    const moved = new Map<string, string>();
    for (const track of arr.tracks) {
        for (const lane of track.automation ?? []) {
            const target = laneTarget(lane);
            if (target !== 'gain' && target !== 'pan') continue;
            const ref = laneRef(target, track);
            if (lane.id && ref !== lane.ref) moved.set(lane.id, ref);
        }
    }
    return moved;
}

/**
 * The tracks, by arrangement id, whose lanes of their gain or pan a change
 * from `before` to `after` added or changed: such a lane is heard through
 * the track's strip, as its fader is, so the track needs one as a change of
 * its mix does (see `mixChanged` in `coreMixer.ts`).
 */
export function mixLanesChanged(before: Arrangement | null | undefined, after: Arrangement): string[] {
    const key = (track: ArrangementTrack) => JSON.stringify((track.automation ?? [])
        .filter((lane) => {
            const target = laneTarget(lane);
            return target === 'gain' || target === 'pan';
        })
        .map((lane) => [lane.id, laneTarget(lane), lane.state ?? 'Play', lane.interp ?? 'Discrete', lane.points]));
    const had = new Map((before?.tracks ?? []).map((track) => [track.id ?? track.ref, key(track)]));
    const changed: string[] = [];
    for (const track of after.tracks) {
        const now = key(track);
        if (now !== '[]' && now !== had.get(track.id ?? track.ref)) changed.push(track.id ?? track.ref);
    }
    return changed;
}
