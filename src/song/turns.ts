/**
 * A dial that is turned by hand, and the song.
 *
 * - **A dial the song moves** (a lane of automation) goes with the hand from the
 *   moment it is touched, and is heard so. While the song plays the hand writes over
 *   the line, and lets it go on where the hand lets go; standing still, the whole line
 *   moves with it. One step of undo.
 *   A choice among words is made with one press: it stays until the line chooses again,
 *   also where the song stands still.
 * - **Any other dial**, turned while the song plays, is only turned. What the hand did
 *   is kept aside as a move, and `keepMove` puts it in the song.
 * - **A knob of a device** does the same through its cable. It is where a hand left it and
 *   not where the song is, so with the song standing still, or its timeline closed, it
 *   changes nothing in the song: it is heard while it moves, and the line after it.
 */

import { create } from 'zustand';
import { useArrangementStore } from '../store/arrangementStore';
import { useTrackLaneViewStore } from '../store/trackLaneViewStore';
import { coversCanvas, useUiViewStore } from '../store/uiViewStore';
import { addressableTrackParams, dialAt, evaluateAutomation, goesInSteps, placeOnDial, trackParamsRevision, type AddressableParam } from './automation';
import { ticksPerMsAt } from './tempoMap';
import { meterAt, timebase } from './time';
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

const ticksPerMs = (arrangement: Arrangement) => ticksPerMsAt(arrangement, useArrangementStore.getState().currentTick());

const loop = () => {
    const { arrangement, loopOn } = useArrangementStore.getState();
    return loopOn ? arrangement?.locations?.find((location) => location.kind === 'loop') : undefined;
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
            const { startTick = 0, endTick = 0 } = loop() ?? {};
            const near = (from: number, to: number) => to > from && to - from <= 2 * EVERY_MS * this.perMs;
            const next: AutomationPoint[] = [{ tick: at, value }];
            // The hand was there to the end of the round, and at the beginning of the next.
            if (pass && last && near(last.tick, endTick)) {
                pass.push({ tick: endTick - 1, value: last.value });
                if (near(startTick, at)) next.unshift({ tick: startTick, value: last.value });
            }
            this.passes.push(next);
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

/** One of several words is chosen, and not turned: one press is all of it. */
const isChoice = (param: AddressableParam) => param.choices !== undefined;

/** The way of a dial that goes in steps. A choice that came a little late is on its beat. */
function stepsOf(points: readonly AutomationPoint[], param: AddressableParam, arrangement: Arrangement): AutomationPoint[] {
    const steps = stepped(points);
    if (!isChoice(param)) return steps;
    const tb = timebase(arrangement);
    return steps.map(({ tick, value }, i) => {
        const { tick: from, ticksPerBeat } = meterAt(tb, tick);
        const on = from + Math.round((tick - from) / ticksPerBeat) * ticksPerBeat;
        return { tick: on < tick && on > (steps[i - 1]?.tick ?? -1) ? on : tick, value };
    });
}

/** How much of its dial it goes over; a choice, from the one there was `before`. */
const reach = (points: readonly AutomationPoint[], param: AddressableParam, before: number) => {
    const places = (isChoice(param) ? [{ value: before }, ...points] : points).map(({ value }) => placeOnDial(param, value));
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

function allMoved(arrangement = useArrangementStore.getState().arrangement): { by: ReadonlyMap<string, Moved>; refs: ReadonlySet<string> } {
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

/** Where a hand has a dial that the song moves. */
export const handInSong = (ref: string): number | undefined => hands.get(ref)?.value ?? passing.getState().get(ref);

/** Where the song has the dial now. */
export function valueInSong(ref: string): number | undefined {
    const held = handInSong(ref);
    if (held !== undefined) return held;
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
/** What knobs turn right now of what the song moves, without a word to the song. */
const passing = create<ReadonlyMap<string, number>>(() => new Map());
export const subscribePassing = passing.subscribe;
let down = false;
/** When a wheel or a key last moved. */
let nudged = -Infinity;
let idle: ReturnType<typeof setTimeout> | undefined;
let ahead: ReturnType<typeof setInterval> | undefined;

/** The line as the hand has it: `now` while it is held, and once it is let go without. */
function written({ lane, param, trace, value, from }: Hand, arrangement: Arrangement, now?: number): Verb[] {
    const perMs = ticksPerMs(arrangement);
    const range = (points: AutomationPoint[], fromTick: number, toTick: number): Verb => ({ kind: 'setAutomationRange', laneId: lane.id, fromTick, toTick, points });
    const [first, last] = [lane.points[0]!, lane.points.at(-1)!];
    if (!trace) {
        const by = placeOnDial(param, value) - placeOnDial(param, from);
        return [range(lane.points.map((point) => ({ tick: point.tick, value: dialAt(param, placeOnDial(param, point.value) + by) })), first.tick, last.tick)];
    }
    const smooth = lane.interp === 'Linear';
    const was = (tick: number) => ({ tick, value: evaluateAutomation(lane.points, tick, lane.interp)! });
    return trace.parts().map((pass, i, all) => {
        const done = pass.at(-1)!.tick;
        const points = smooth ? fewer(pass, param) : stepsOf(pass, param, arrangement);
        const start = points[0]!.tick;
        if (start > 0 && start > first.tick) points.unshift(was(start - 1));
        if (now !== undefined && i === all.length - 1) {
            const end = Math.round(now + AHEAD_MS * perMs);
            return range([...points, { tick: end, value }], points[0]!.tick, end);
        }
        // Where the line has nothing more to say the dial stays as the hand left it.
        if (done >= last.tick) return range(points, points[0]!.tick, done);
        if (isChoice(param)) {
            // What was chosen stays until the line chooses again.
            const next = lane.points.find((point, at) => point.tick > done && point.value !== lane.points[at - 1]?.value);
            return range(points, points[0]!.tick, next ? next.tick - 1 : last.tick);
        }
        const back = done + (smooth ? Math.max(1, Math.round(BACK_MS * perMs)) : 1);
        return range([...points, was(back)], points[0]!.tick, back);
    });
}

function show(): void {
    const { arrangement, isPlaying, currentTick, previewGesture } = useArrangementStore.getState();
    if (!arrangement || !hands.size) return;
    const now = currentTick();
    for (const hand of hands.values()) if (isPlaying || isChoice(hand.param)) hand.trace?.add(now, hand.value);
    previewGesture([...hands.values()].flatMap((hand) => written(hand, arrangement, now)));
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
        hand = { ...moved, value, from, trace: isPlaying || isChoice(moved.param) ? new Trace(ticksPerMs(arrangement!)) : null };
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
    if (passing.getState().size) passing.setState(new Map(), true);
    if (hands.size && !kept) {
        hands.clear();
        useArrangementStore.getState().abortGesture();
    } else if (hands.size) {
        const { arrangement, currentTick, isPlaying, previewGesture, commitGesture } = useArrangementStore.getState();
        const all = [...hands.values()];
        if (isPlaying) for (const hand of all) hand.trace?.add(currentTick(), hand.value);
        hands.clear();
        if (arrangement) previewGesture(all.flatMap((hand) => written(hand, arrangement)));
        commitGesture();
    }
    restMove();
}

// ---- a dial the song does not move yet --------------------------------------------

interface MovedDial {
    ref: string;
    /** The track whose sound goes through it. */
    trackId: string;
    param: AddressableParam;
    /** Where it was before the hand came. */
    before: number;
    points: readonly AutomationPoint[];
}

/** What a hand just did while the song played: not in the song, but one press away. */
export interface Move {
    id: number;
    /** The card it was made on, of several the first. */
    node: string;
    dials: readonly MovedDial[];
    /** From where to where in the song. */
    span: readonly [from: number, to: number];
    held: boolean;
}

export const useMove = create<{ move: Move | null }>(() => ({ move: null }));

/** The turning that goes on, before it is known to be a move. */
let turning: { id: number; node: string; since: number; last: number; dials: Map<string, { before: unknown; value: number; trace: Trace }> } | null = null;
let moves = 0;
let waits: ReturnType<typeof setTimeout> | undefined;

/** The dial at `ref`, where a lane can move it, with the first track whose sound goes through it. */
function dialOf(arrangement: Arrangement, ref: string): { trackId: string; param: AddressableParam } | undefined {
    for (const track of arrangement.tracks) {
        const param = paramOf(arrangement, track, ref);
        if (param) return { trackId: track.id ?? track.ref, param };
    }
    return undefined;
}

function tellMove(held: boolean): void {
    const { arrangement } = useArrangementStore.getState();
    if (!turning || !arrangement) return;
    // The one that went furthest first: its line is the one that is shown.
    const dials = [...turning.dials].flatMap(([ref, { before, trace }]) => {
        // Asked now and not as the hand came: right after Play a new track is not in the patch yet.
        const dial = dialOf(arrangement, ref);
        if (!dial) return [];
        const { param } = dial;
        const way = trace.points().map(({ tick, value }) => ({ tick, value: Math.min(param.max, Math.max(param.min, value)) }));
        const points = goesInSteps(param) ? stepsOf(way, param, arrangement) : fewer(way, param);
        const was = typeof before === 'number' ? before : param.default;
        return [{ ref, ...dial, before: was, points, way: reach(points, param, was) }];
    }).filter(({ way }) => way > STILL).sort((a, b) => b.way - a.way);
    if (!dials.length) return;
    clearTimeout(waits);
    const ticks = dials.flatMap(({ points }) => points.map(({ tick }) => tick));
    useMove.setState({ move: { id: turning.id, node: turning.node, dials, span: [Math.min(...ticks), Math.max(...ticks)], held } });
}

/** Turned for a while; a choice is played with one press. */
function isPlayed(arrangement: Arrangement | null): boolean {
    if (!turning || !arrangement) return false;
    if (turning.last - turning.since >= PLAYED_MS) return true;
    return [...turning.dials.keys()].every((ref) => {
        const param = dialOf(arrangement, ref)?.param;
        return param && isChoice(param);
    });
}

/** The song plays, and the timeline is there to take what a hand does. */
function takes(): boolean {
    const { dockOpen, surface } = useUiViewStore.getState();
    return useArrangementStore.getState().isPlaying && dockOpen && !coversCanvas(surface);
}

type Turn = { ref: string; value: number; before: unknown };

const listeners = new Set<(turns: readonly Turn[]) => void>();
/** Hear of every dial that a hand turns while the song plays and does not move it itself, whatever comes of it. */
export function onTurn(listener: (turns: readonly Turn[]) => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}
const tell = (turns: readonly Turn[]) => { if (useArrangementStore.getState().isPlaying) for (const listener of listeners) listener(turns); };

/** A hand set inputs of `node` to `values`; `before` is what they held. It becomes a move only while the song plays and the timeline is there to take it. */
export function dialTurned(node: string, values: Readonly<Record<string, unknown>>, before: Readonly<Record<string, unknown>>): void {
    if (!byHand()) return;
    const turns = Object.entries(values).flatMap(([port, value]): Turn[] => typeof value === 'number' ? [{ ref: `${node}.${port}`, value, before: before[port] }] : []);
    tell(turns);
    if (!takes()) return;
    // One pointer turns the dials of one card.
    if (turning?.node !== node) turning = null;
    turned(turns);
}

function turned(dials: readonly Turn[]): void {
    const { arrangement, currentTick } = useArrangementStore.getState();
    if (!arrangement) return;
    const tick = currentTick();
    for (const { ref, value, before } of dials) {
        let dial = turning?.dials.get(ref);
        if (!dial) {
            dial = { before, value, trace: new Trace(ticksPerMs(arrangement)) };
            turning ??= { id: ++moves, node: ref.slice(0, ref.lastIndexOf('.')), since: performance.now(), last: 0, dials: new Map() };
            turning.dials.set(ref, dial);
        }
        dial.value = value;
        dial.trace.add(tick, value);
    }
    if (!turning) return;
    turning.last = performance.now();
    if (isPlayed(arrangement)) tellMove(true);
    holds();
}

/** Where each control of a device is, and where it was before that. */
const knobs = new Map<string, readonly [now: number, before: number]>();

/**
 * A control of a device, `knob`, went from `before` to `value`, and with it the dials
 * its cables lead to. They are heard so by themselves (`Hand` in `oj-timeline`'s
 * `host.rs` says for how long); this is what the song makes of it. Many a
 * hand turns several at once: they are one move.
 */
export function knobTurned(knob: string, refs: readonly string[], value: number, before: number): void {
    const [at, was] = knobs.get(knob) ?? [before, before];
    if (value === at) return;
    knobs.set(knob, [value, at]);
    // One that is worn trembles between two places: that is no hand.
    const isHeld = refs.some((ref) => hands.has(ref) || passing.getState().has(ref) || turning?.dials.has(ref));
    if (value === was && !isHeld) return;
    if (value !== was) nudged = performance.now();
    const free: string[] = [];
    for (const ref of refs) {
        const param = movedBySong(ref)?.param;
        if (!param) free.push(ref);
        else {
            const there = Math.min(param.max, Math.max(param.min, value));
            if (takes()) turnInSong(ref, there);
            else passing.setState(new Map(passing.getState()).set(ref, there), true);
        }
    }
    const turns = free.map((ref) => ({ ref, value, before }));
    tell(turns);
    if (free.length && takes()) turned(turns);
    if (value !== was) holds();
}

/** The hand is off: the move waits a while to be taken. */
function restMove(): void {
    if (!turning) return;
    const { arrangement, isPlaying, currentTick } = useArrangementStore.getState();
    if (isPlaying) for (const { trace, value } of turning.dials.values()) trace.add(currentTick(), value);
    if (isPlayed(arrangement)) {
        tellMove(false);
        const { id } = turning;
        if (!looked && useMove.getState().move?.id === id) waits = setTimeout(() => dropMove(id), WAITS_MS);
    }
    turning = null;
}

/** It was not meant for the song. */
export function dropMove(id?: number): void {
    if (id !== undefined && useMove.getState().move?.id !== id) return;
    looked = false;
    useMove.setState({ move: null });
}

let looked = false;

/** Someone looks at it, or no longer: it does not go away under their hand. */
export function lookAtMove(looking: boolean): void {
    clearTimeout(waits);
    looked = looking;
    const id = useMove.getState().move?.id;
    if (!looking && id !== undefined) waits = setTimeout(() => dropMove(id), WAITS_MS / 3);
}

/** The lines that turn `moved` dials as a hand did, each on its track. */
function drawLines(arrangement: Arrangement, moved: readonly MovedDial[], mintId: (prefix: string) => string): { verbs: Verb[]; kept: Array<{ trackId: string; id: string }> } {
    const kept: Array<{ trackId: string; id: string }> = [];
    const verbs = arrangement.tracks.flatMap((track): Verb[] => {
        const trackId = track.id ?? track.ref;
        const dials = moved.filter((dial) => dial.trackId === trackId);
        // A line of it that was drawn before, and is off or empty, makes way.
        const old = (track.automation ?? []).filter((lane) => lane.id && dials.some(({ ref }) => ref === lane.ref));
        const index = (track.automation ?? []).length - old.length;
        return [
            ...old.map((lane): Verb => ({ kind: 'removeAutomationLane', laneId: lane.id! })),
            ...dials.map(({ ref, param, before, points }, i): Verb => {
                const start = points[0]!.tick;
                const lane = { id: mintId('lane'), ref, param: param.id, ...(goesInSteps(param) ? {} : { interp: 'Linear' as const }), points: [...(start > 0 ? [{ tick: start - 1, value: before }] : []), ...points] };
                kept.push({ trackId, id: lane.id });
                return { kind: 'addAutomationLane', trackId, index: index + i, lane };
            }),
        ];
    });
    return { verbs, kept };
}

/** Where hands had a dial along the song, and what it was before. */
export interface Trail {
    ref: string;
    before: number;
    points: readonly AutomationPoint[];
}

/** The lines for trails of dials that no line moves yet. A hand that was not quite still leaves none. */
export function linesOf(arrangement: Arrangement, trails: readonly Trail[], mintId: (prefix: string) => string): Verb[] {
    const rests = REST_MS * ticksPerMs(arrangement);
    return drawLines(arrangement, trails.flatMap(({ ref, before, points: raw }): MovedDial[] => {
        const dial = allMoved(arrangement).by.has(ref) ? undefined : dialOf(arrangement, ref);
        if (!dial) return [];
        // A hand that rested did not glide to where it went next.
        const way = raw.flatMap((point, i): AutomationPoint[] => {
            const last = raw[i - 1];
            return last && point.tick - last.tick > rests && point.value !== last.value ? [{ tick: Math.round(point.tick) - 1, value: last.value }, point] : [point];
        });
        const points = goesInSteps(dial.param) ? stepsOf(way, dial.param, arrangement) : fewer(way, dial.param);
        return reach(points, dial.param, before) > STILL ? [{ ref, ...dial, before, points }] : [];
    }), mintId).verbs;
}

/** Put the move in the song: from now on the song turns those dials so. One step of undo. */
export function keepMove(): string[] {
    // A hand on a device can still be turning: from here on it writes over the line.
    restMove();
    const { move } = useMove.getState();
    const { arrangement, mintId, apply } = useArrangementStore.getState();
    dropMove();
    if (!move || !arrangement) return [];
    const { verbs, kept } = drawLines(arrangement, move.dials, mintId);
    if (!kept.length) return [];
    apply([{ kind: 'compound', verbs }]);
    useTrackLaneViewStore.getState().showAutomationLane(kept[0]!.trackId, kept[0]!.id);
    return kept.map(({ id }) => id);
}

/** Know when a hand is on something, and when it lets go. */
export function followHands(): () => void {
    // A wheel, a key or a knob is only let go after a while. What a hand does next does not wait
    // for that: an undo right after it takes back this turn.
    const settle = () => { if (!down && (hands.size || turning)) letGo(); };
    const press = () => { settle(); down = true; };
    const nudge = (event: Event) => {
        if (event instanceof KeyboardEvent && (event.ctrlKey || event.metaKey)) settle();
        nudged = performance.now();
    };
    // After the dial has heard of it itself.
    const lift = () => {
        down = false;
        setTimeout(letGo, 0, true);
    };
    const nudges = ['wheel', 'keydown'] as const;
    const lifts = ['pointerup', 'pointercancel'] as const;
    window.addEventListener('pointerdown', press, true);
    for (const type of nudges) window.addEventListener(type, nudge, { capture: true, passive: true });
    for (const type of lifts) window.addEventListener(type, lift, true);
    // The window's own: a press takes the focus from what had it, and that is no hand let go.
    window.addEventListener('blur', lift);
    const unwatch = useArrangementStore.subscribe((now, before) => { if (before.isPlaying && !now.isPlaying) settle(); });
    return () => {
        unwatch();
        window.removeEventListener('pointerdown', press, true);
        for (const type of nudges) window.removeEventListener(type, nudge, true);
        for (const type of lifts) window.removeEventListener(type, lift, true);
        window.removeEventListener('blur', lift);
        down = false;
        letGo();
        dropMove();
    };
}
