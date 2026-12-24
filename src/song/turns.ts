/**
 * A dial that is turned by hand, and the song.
 *
 * - **A dial the song moves** (a lane of automation) goes with the hand from the
 *   moment it is touched, and is heard so. While the song plays the hand writes over
 *   the line, and lets it go on where the hand lets go; standing still, the whole line
 *   moves with it. One step of undo.
 * - **Any other dial**, turned while the song plays, is only turned. What the hand did
 *   is kept aside as a move, and `keepMove` puts it in the song.
 */

import { create } from 'zustand';
import { useArrangementStore } from '../store/arrangementStore';
import { useTrackLaneViewStore } from '../store/trackLaneViewStore';
import { coversCanvas, useUiViewStore } from '../store/uiViewStore';
import { addressableTrackParams, dialAt, evaluateAutomation, goesInSteps, placeOnDial, trackParamsRevision, type AddressableParam } from './automation';
import { DEFAULT_PPQ } from './time';
import type { Arrangement, ArrangementTrack, AutomationLane, AutomationPoint } from './types';
import type { Verb } from './verbs';

/** The line is written this far ahead of the playhead while a hand holds it, so that the hand is what is heard. */
const AHEAD_MS = 1000;
/** So often, for the line to stay ahead. */
const EVERY_MS = 250;
/** Let go, the dial goes back to the line in this time. */
const BACK_MS = 200;
/** A wheel or a key lets go when nothing came for so long. */
const IDLE_MS = 600;
/** A hand that rested for longer than this did not glide to where it goes next. */
const REST_MS = 120;
/** How far off the hand's way, of the whole dial, a written line may be. */
const NEAR = 0.004;
/** Less of its dial than this is a hand that was not quite still. */
const STILL = 0.02;
/** A turn shorter than this is setting the dial, not playing it. */
const PLAYED_MS = 250;
/** A move that nobody takes goes away. */
const WAITS_MS = 9000;

const ticksPerMs = (arrangement: Arrangement) => ((arrangement.ppq ?? DEFAULT_PPQ) * arrangement.tempoBpm) / 60_000;

const loopEnd = () => {
    const { arrangement, loopOn } = useArrangementStore.getState();
    return loopOn ? arrangement?.locations?.find((location) => location.kind === 'loop')?.endTick : undefined;
};

// ---- what a hand did ----------------------------------------------------------

/** Where a hand had a dial, along the song. When the song jumps back, what comes next lies over what was there. */
class Trace {
    private readonly passes: AutomationPoint[][] = [];
    private readonly perMs: number;

    constructor(perMs: number) {
        this.perMs = perMs;
    }

    add(tick: number, value: number): void {
        const at = Math.max(0, Math.round(tick));
        const pass = this.passes.at(-1);
        const last = pass?.at(-1);
        // The playhead that is drawn goes back a hair now and then; a loop goes back further.
        if (!pass || !last || at < last.tick - 100 * this.perMs) {
            const end = loopEnd();
            // The hand was there to the end of the round.
            if (last && end !== undefined && end > last.tick && end - last.tick <= 2 * EVERY_MS * this.perMs) pass!.push({ tick: end - 1, value: last.value });
            this.passes.push([{ tick: at, value }]);
        } else if (at <= last.tick) last.value = value;
        else {
            if (at - last.tick > REST_MS * this.perMs && value !== last.value) pass.push({ tick: at - 1, value: last.value });
            pass.push({ tick: at, value });
        }
    }

    /** Each pass of the song, on its own. */
    parts(): readonly (readonly AutomationPoint[])[] {
        return this.passes;
    }

    /** All of it, the later over the earlier. */
    points(): AutomationPoint[] {
        return this.passes.reduce<AutomationPoint[]>((under, pass) => {
            const [from, to] = [pass[0]!.tick, pass.at(-1)!.tick];
            return [...under.filter(({ tick }) => tick < from), ...pass, ...under.filter(({ tick }) => tick > to)];
        }, []);
    }
}

/** The same way with as few points as draw it. */
export function fewer(points: readonly AutomationPoint[], param: AddressableParam): AutomationPoint[] {
    if (points.length < 3) return [...points];
    const [first, last] = [points[0]!, points.at(-1)!];
    let furthest = 0;
    let off = NEAR;
    for (let i = 1; i < points.length - 1; i++) {
        const { tick, value } = points[i]!;
        const straight = first.value + (last.value - first.value) * ((tick - first.tick) / (last.tick - first.tick || 1));
        const far = Math.abs(placeOnDial(param, value) - placeOnDial(param, straight));
        if (far > off) [off, furthest] = [far, i];
    }
    if (!furthest) return [first, last];
    return [...fewer(points.slice(0, furthest + 1), param).slice(0, -1), ...fewer(points.slice(furthest), param)];
}

/** The same way in steps: a point where the value changes, and where it ends. */
const stepped = (points: readonly AutomationPoint[]) => points.filter(({ value }, i) => value !== points[i - 1]?.value || i === points.length - 1);

/** How much of its dial it goes over. */
const reach = (points: readonly AutomationPoint[], param: AddressableParam) => {
    const places = points.map(({ value }) => placeOnDial(param, value));
    return Math.max(...places) - Math.min(...places);
};

// ---- the dials the song moves ---------------------------------------------------

export interface Moved {
    track: ArrangementTrack;
    lane: AutomationLane & { id: string };
    param: AddressableParam;
}

let params = new Map<string, AddressableParam | null>();
let paramsAt = -1;

/** What a track's lane at `ref` moves, as long as it is heard. */
function paramOf(arrangement: Arrangement, track: ArrangementTrack, ref: string): AddressableParam | null {
    if (paramsAt !== trackParamsRevision()) [params, paramsAt] = [new Map(), trackParamsRevision()];
    const key = `${track.id ?? track.ref} ${ref}`;
    let param = params.get(key);
    if (param === undefined) params.set(key, param = addressableTrackParams(arrangement, track).find((one) => one.ref === ref) ?? null);
    return param?.status ? null : param;
}

const heard = new WeakMap<Arrangement, { revision: number; by: Map<string, Moved>; refs: ReadonlySet<string> }>();
const NOTHING: ReadonlySet<string> = new Set();

function allMoved(): { by: ReadonlyMap<string, Moved>; refs: ReadonlySet<string> } {
    const { arrangement } = useArrangementStore.getState();
    if (!arrangement) return { by: new Map(), refs: NOTHING };
    let known = heard.get(arrangement);
    if (known?.revision !== trackParamsRevision()) {
        const by = new Map<string, Moved>();
        for (const track of arrangement.tracks) for (const lane of track.automation ?? []) {
            if (!lane.id || !lane.points.length || lane.state === 'Off' || lane.state === 'Write' || by.has(lane.ref)) continue;
            const param = paramOf(arrangement, track, lane.ref);
            if (param) by.set(lane.ref, { track, lane: lane as Moved['lane'], param });
        }
        known = { revision: trackParamsRevision(), by, refs: by.size ? new Set(by.keys()) : NOTHING };
        heard.set(arrangement, known);
    }
    return known;
}

/** The lane that moves the dial at `ref` (`node.port`, or a track's level or pan), if the song does. */
export const movedBySong = (ref: string): Moved | undefined => allMoved().by.get(ref);

/** Every dial the song moves. */
export const refsMoved = (): ReadonlySet<string> => allMoved().refs;

/** Where the song has the dial now. */
export function valueInSong(ref: string): number | undefined {
    const held = hands.get(ref);
    if (held) return held.value;
    const moved = movedBySong(ref);
    return moved && evaluateAutomation(moved.lane.points, useArrangementStore.getState().currentTick(), moved.lane.interp);
}

interface Hand extends Moved {
    value: number;
    /** Where the dial was when the hand came. */
    from: number;
    /** What it did while the song played; none while it stood still. */
    trace: Trace | null;
}

const hands = new Map<string, Hand>();
let down = false;
/** When a wheel or a key last moved. */
let nudged = -Infinity;
let idle: ReturnType<typeof setTimeout> | undefined;
let ahead: ReturnType<typeof setInterval> | undefined;

/** The line as the hand has it: `now` while it is held, and once it is let go without. */
function written({ lane, param, trace, value, from }: Hand, perMs: number, now?: number): Verb[] {
    const range = (points: AutomationPoint[], fromTick: number, toTick: number): Verb => ({ kind: 'setAutomationRange', laneId: lane.id, fromTick, toTick, points });
    const [first, last] = [lane.points[0]!, lane.points.at(-1)!];
    if (!trace) {
        const by = placeOnDial(param, value) - placeOnDial(param, from);
        return [range(lane.points.map((point) => ({ tick: point.tick, value: dialAt(param, placeOnDial(param, point.value) + by) })), first.tick, last.tick)];
    }
    const smooth = lane.interp === 'Linear';
    const was = (tick: number) => ({ tick, value: evaluateAutomation(lane.points, tick, lane.interp)! });
    return trace.parts().map((pass, i, all) => {
        const start = pass[0]!.tick;
        const done = pass.at(-1)!.tick;
        const points = smooth ? fewer(pass, param) : stepped(pass);
        if (start > 0 && start > first.tick) points.unshift(was(start - 1));
        if (now !== undefined && i === all.length - 1) {
            const end = Math.round(now + AHEAD_MS * perMs);
            return range([...points, { tick: end, value }], points[0]!.tick, end);
        }
        // Where the line has nothing more to say the dial stays as the hand left it.
        if (done >= last.tick) return range(points, points[0]!.tick, done);
        const back = done + (smooth ? Math.max(1, Math.round(BACK_MS * perMs)) : 1);
        return range([...points, was(back)], points[0]!.tick, back);
    });
}

function show(): void {
    const { arrangement, isPlaying, currentTick, previewGesture } = useArrangementStore.getState();
    if (!arrangement || !hands.size) return;
    const now = currentTick();
    const perMs = ticksPerMs(arrangement);
    if (isPlaying) for (const hand of hands.values()) hand.trace?.add(now, hand.value);
    previewGesture([...hands.values()].flatMap((hand) => written(hand, perMs, now)));
}

/** A hand has the dial at `ref`, which the song moves, at `value`. False when the song does not move it. */
export function turnInSong(ref: string, value: number): boolean {
    let hand = hands.get(ref);
    if (!hand) {
        const moved = movedBySong(ref);
        const from = valueInSong(ref);
        if (!moved || from === undefined) return false;
        const { arrangement, isPlaying, beginGesture } = useArrangementStore.getState();
        if (!hands.size) {
            beginGesture('Turn a dial');
            if (isPlaying) ahead = setInterval(show, EVERY_MS);
        }
        hand = { ...moved, value, from, trace: isPlaying ? new Trace(ticksPerMs(arrangement!)) : null };
        hands.set(ref, hand);
        // The line the hand writes is there to see.
        useTrackLaneViewStore.getState().showAutomationLane(moved.track.id ?? moved.track.ref, moved.lane.id);
    }
    hand.value = value;
    show();
    holds();
    return true;
}

/** Whether a hand is on something now: what the assistant sets, or an undo, is no hand on a dial. */
const byHand = () => down || performance.now() - nudged < IDLE_MS;

/** The hand is still there: a pointer until it is up, a wheel or a key for a moment. */
function holds(): void {
    clearTimeout(idle);
    if (!down) idle = setTimeout(letGo, IDLE_MS, true);
}

/** The hand is off every dial. Not `kept`, it takes back what it did. */
export function letGo(kept = true): void {
    clearTimeout(idle);
    clearInterval(ahead);
    if (hands.size && !kept) {
        hands.clear();
        useArrangementStore.getState().abortGesture();
    } else if (hands.size) {
        const { arrangement, currentTick, isPlaying, previewGesture, commitGesture } = useArrangementStore.getState();
        const all = [...hands.values()];
        if (isPlaying) for (const hand of all) hand.trace?.add(currentTick(), hand.value);
        hands.clear();
        if (arrangement) previewGesture(all.flatMap((hand) => written(hand, ticksPerMs(arrangement))));
        commitGesture();
    }
    restMove();
}

// ---- a dial the song does not move yet --------------------------------------------

interface MovedDial {
    ref: string;
    param: AddressableParam;
    /** Where it was before the hand came. */
    before: number;
    points: readonly AutomationPoint[];
}

/** What a hand just did while the song played: not in the song, but one press away. */
export interface Move {
    id: number;
    node: string;
    trackId: string;
    dials: readonly MovedDial[];
    /** From where to where in the song. */
    span: readonly [from: number, to: number];
    held: boolean;
}

export const useMove = create<{ move: Move | null }>(() => ({ move: null }));

/** The turning that goes on, before it is known to be a move. */
let turning: { id: number; node: string; trackId: string; since: number; last: number; dials: Map<string, { param: AddressableParam; before: number; value: number; trace: Trace }> } | null = null;
let moves = 0;
let waits: ReturnType<typeof setTimeout> | undefined;

/** The track whose sound goes through `node`, the chosen one first, with the dials of it a lane can move. */
function trackThrough(arrangement: Arrangement, refs: readonly string[]): { trackId: string; params: AddressableParam[] } | undefined {
    for (const track of arrangement.tracks) {
        const found = refs.flatMap((ref) => paramOf(arrangement, track, ref) ?? []);
        if (found.length) return { trackId: track.id ?? track.ref, params: found };
    }
    return undefined;
}

function tellMove(held: boolean): void {
    if (!turning) return;
    // The one that went furthest first: its line is the one that is shown.
    const dials = [...turning.dials].map(([ref, { param, before, trace }]) => {
        const points = goesInSteps(param) ? stepped(trace.points()) : fewer(trace.points(), param);
        return { ref, param, before, points, way: reach(points, param) };
    }).filter(({ way }) => way > STILL).sort((a, b) => b.way - a.way);
    if (!dials.length) return;
    const ticks = dials.flatMap(({ points }) => points.map(({ tick }) => tick));
    useMove.setState({ move: { id: turning.id, node: turning.node, trackId: turning.trackId, dials, span: [Math.min(...ticks), Math.max(...ticks)], held } });
}

/** A hand set inputs of `node` to `values`; `before` is what they held. Heard of only while the song plays and the timeline is there to take it. */
export function dialTurned(node: string, values: Readonly<Record<string, unknown>>, before: Readonly<Record<string, unknown>>): void {
    const { arrangement, isPlaying, currentTick } = useArrangementStore.getState();
    const { dockOpen, surface } = useUiViewStore.getState();
    if (!arrangement || !isPlaying || !dockOpen || coversCanvas(surface) || !byHand()) return;
    const turned = Object.entries(values).filter((entry): entry is [string, number] => typeof entry[1] === 'number');
    const through = trackThrough(arrangement, turned.map(([port]) => `${node}.${port}`));
    if (!through) return;
    if (turning?.node !== node) turning = { id: ++moves, node, trackId: through.trackId, since: performance.now(), last: 0, dials: new Map() };
    const tick = currentTick();
    for (const param of through.params) {
        const value = turned.find(([port]) => `${node}.${port}` === param.ref)![1];
        let dial = turning.dials.get(param.ref);
        if (!dial) {
            const held = before[param.ref.slice(node.length + 1)];
            dial = { param, before: typeof held === 'number' ? held : param.default, value, trace: new Trace(ticksPerMs(arrangement)) };
            dial.trace.add(tick, dial.before);
            turning.dials.set(param.ref, dial);
        }
        dial.value = value;
        dial.trace.add(tick, value);
    }
    turning.last = performance.now();
    clearTimeout(waits);
    if (turning.last - turning.since >= PLAYED_MS) tellMove(true);
    holds();
}

/** The hand is off: the move waits a while to be taken. */
function restMove(): void {
    if (!turning) return;
    const { isPlaying, currentTick } = useArrangementStore.getState();
    if (isPlaying) for (const { trace, value } of turning.dials.values()) trace.add(currentTick(), value);
    if (turning.last - turning.since >= PLAYED_MS) {
        tellMove(false);
        const { id } = turning;
        waits = setTimeout(() => dropMove(id), WAITS_MS);
    }
    turning = null;
}

/** It was not meant for the song. */
export function dropMove(id?: number): void {
    if (id === undefined || useMove.getState().move?.id === id) useMove.setState({ move: null });
}

/** Someone looks at it, or no longer: it does not go away under their hand. */
export function lookAtMove(looking: boolean): void {
    clearTimeout(waits);
    const id = useMove.getState().move?.id;
    if (!looking && id !== undefined) waits = setTimeout(() => dropMove(id), WAITS_MS / 3);
}

/** Put the move in the song: from now on the song turns those dials so. One step of undo. */
export function keepMove(): string[] {
    const { move } = useMove.getState();
    const { arrangement, mintId, apply } = useArrangementStore.getState();
    const track = arrangement?.tracks.find((item) => (item.id ?? item.ref) === move?.trackId);
    dropMove();
    if (!move || !track) return [];
    const lanes = move.dials.map(({ ref, param, before, points }) => {
        const start = points[0]!.tick;
        return { id: mintId('lane'), ref, param: param.id, ...(goesInSteps(param) ? {} : { interp: 'Linear' as const }), points: [...(start > 0 ? [{ tick: start - 1, value: before }] : []), ...points] };
    });
    // A line of it that was drawn before, and is off or empty, makes way.
    const old = (track.automation ?? []).filter((lane) => lane.id && lanes.some(({ ref }) => ref === lane.ref));
    const index = (track.automation ?? []).length - old.length;
    apply([{ kind: 'compound', verbs: [
        ...old.map((lane): Verb => ({ kind: 'removeAutomationLane', laneId: lane.id! })),
        ...lanes.map((lane, i): Verb => ({ kind: 'addAutomationLane', trackId: move.trackId, index: index + i, lane })),
    ] }]);
    useTrackLaneViewStore.getState().showAutomationLane(move.trackId, lanes[0]!.id);
    return lanes.map(({ id }) => id);
}

/** Know when a hand is on something, and when it lets go. */
export function followHands(): () => void {
    const press = () => { down = true; };
    const nudge = () => { nudged = performance.now(); };
    // After the dial has heard of it itself.
    const lift = () => {
        down = false;
        setTimeout(letGo, 0, true);
    };
    const nudges = ['wheel', 'keydown'] as const;
    const lifts = ['pointerup', 'pointercancel', 'blur'] as const;
    window.addEventListener('pointerdown', press, true);
    for (const type of nudges) window.addEventListener(type, nudge, { capture: true, passive: true });
    for (const type of lifts) window.addEventListener(type, lift, true);
    return () => {
        window.removeEventListener('pointerdown', press, true);
        for (const type of nudges) window.removeEventListener(type, nudge, true);
        for (const type of lifts) window.removeEventListener(type, lift, true);
        down = false;
        letGo();
        dropMove();
    };
}
