/**
 * The points on the line of a clip's gain, under a hand: put on, pulled along
 * and up and down, and taken off. Each is one step of undo.
 */

import type { ArrangementClip, ClipEnvelopePoint } from '../../song/types';
import { timebase } from '../../song/time';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { gainAt, gainHeight, levelAt } from './clipShape';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';

type Line = readonly ClipEnvelopePoint[];

/** A silent clip has only its line to say how loud a part of it is. */
const ownGain = (clip: ArrangementClip): number => clip.gain || 1;

const setLine = (clip: ArrangementClip, line: Line): Verb[] => [
    ...(clip.gain === 0 ? [{ kind: 'setClipGain', clipId: clip.id!, gain: undefined } as const] : []),
    { kind: 'setClipEnvelope', clipId: clip.id!, envelope: line.length ? [...line] : undefined },
];
const lineOf = (clip: ArrangementClip): Line => (clip.gain === 0 ? clip.envelope?.map(({ tick }) => ({ tick, gain: 0 })) : clip.envelope) ?? [];

/** The point `at` of the clip's line, `by` ticks further and at `gain`: it never passes the ones beside it. */
export function pointMoved(clip: ArrangementClip, at: number, by: number, gain: number, line = lineOf(clip)): Verb[] {
    const [least, most] = [line[at - 1]?.tick ?? 0, line[at + 1]?.tick ?? clip.lengthTick];
    const tick = Math.max(least, Math.min(most, line[at]!.tick + Math.round(by)));
    return setLine(clip, line.map((point, i) => (i === at ? { tick, gain: gain / ownGain(clip) } : point)));
}

/** The clip's line without its point `at`. */
export const pointGone = (clip: ArrangementClip, at: number): Verb[] => setLine(clip, lineOf(clip).filter((_, i) => i !== at));

/** A hand on the point `at` of a clip's line, or with `added` on a new one it puts at that tick. `held` hears which it has, and that it let go. */
export function pullPoint(event: React.PointerEvent<HTMLElement>, clip: ArrangementClip, hold: { at: number } | { added: number }, height: number, pxPerTick: number, held: (at: number | null) => void): void {
    const store = useArrangementStore.getState();
    const { arrangement } = store;
    if (event.button !== 0 || clip.locked || !arrangement || store.isGestureOpen()) return;
    event.stopPropagation();
    let line = lineOf(clip);
    let at = 'at' in hold ? hold.at : line.findIndex(({ tick }) => tick === hold.added);
    const isNew = at < 0;
    if (isNew && 'added' in hold) {
        const after = line.findIndex(({ tick }) => tick > hold.added);
        at = after < 0 ? line.length : after;
        line = [...line.slice(0, at), { tick: hold.added, gain: levelAt(clip, hold.added) / ownGain(clip) }, ...line.slice(at)];
    }
    const point = line[at]!;
    const own = ownGain(clip) * point.gain;
    const context = useEditingContextStore.getState();
    const { ticksPerBeat, ticksPerBar } = timebase(arrangement);
    const gridUnitTicks = gridTicks(context.gridUnit, ticksPerBeat, ticksPerBar, pxPerTick);
    const songTick = clip.startTick + point.tick;
    /** Each way is taken once the hand has gone a little along it: a point pulled up stays on its beat. */
    let [along, up] = [false, false];
    let [place, y] = [gainHeight(own), event.clientY];
    let [by, gain] = [0, own];
    const { clientX: startX, clientY: startY } = event;
    store.beginGesture(isNew ? 'Point on the gain line' : 'Move point of the gain line');
    if (isNew) store.previewGesture(setLine(clip, line));
    held(at);
    const finish = (kept: boolean) => {
        letGo();
        held(null);
        const now = useArrangementStore.getState();
        if (kept && (isNew || by || gain !== own)) now.commitGesture(); else now.abortGesture();
    };
    const letGo = ownPointerGesture(event.pointerId, {
        move: (move) => {
            along ||= Math.abs(move.clientX - startX) >= POINTER_DRAG_THRESHOLD_PX * 1.5;
            up ||= Math.abs(move.clientY - startY) >= POINTER_DRAG_THRESHOLD_PX;
            if (along) {
                const rawTick = songTick + (move.clientX - startX) / pxPerTick;
                by = snapTimeline({ rawTick, gridUnitTicks, anchorTicks: [], pxPerTick, mode: context.snapMode, invert: move.ctrlKey || move.metaKey, target: context.snapTarget }).tick - songTick;
            }
            if (up) {
                place += ((y - move.clientY) / height) * (move.shiftKey ? 0.1 : 1);
                gain = gainAt(place, height, move.shiftKey);
            }
            y = move.clientY;
            if (along || up) useArrangementStore.getState().previewGesture(pointMoved(clip, at, by, gain, line));
        },
        commit: () => finish(true),
        abort: () => finish(false),
    });
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
}
