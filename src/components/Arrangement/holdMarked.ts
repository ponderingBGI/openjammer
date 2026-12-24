import { pointAt } from '../../song/pointed';
import { carried, lanesDown, levelled, movedBy, type Stretch } from '../../song/stretch';
import type { Arrangement } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { gainAt, gainHeight, movedInDb } from './clipShape';
import { POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';

interface Place { x: number; y: number; /** With Shift: a tenth of the way. */ fine?: boolean }

type Drag = (show: (at: Place) => void, end: (kept: boolean) => void) => void;

/** The same ids for each try of one gesture, so what is drawn of the clips it makes stays. */
function sameIds(): () => (prefix: string) => string {
    const ids: Record<string, string> = {};
    return () => {
        const minted: Record<string, number> = {};
        return (prefix) => (ids[`${prefix}${(minted[prefix] = (minted[prefix] ?? 0) + 1)}`] ??= useArrangementStore.getState().mintId(prefix));
    };
}

interface Hold {
    /** The song and the stretch in it as the hand found them. */
    song: Arrangement;
    marked: Stretch;
    /** The end the hand is on, else it is on the whole. */
    end?: 'start' | 'end';
    /** What is there stays, and another goes along. */
    copy: boolean;
    from: Place;
    /** Where a tick of the song is on the paper, and the one a place is on: snapped, and never `not`. */
    xOf: (tick: number) => number;
    tickAt: (x: number, not?: number) => number;
    /** The track of the lane that is `y` far down the paper. */
    trackAt: (y: number) => string | undefined;
    drag: Drag;
    /** Pressed, and no more. */
    press: () => void;
}

/** The marked part of the timeline under a hand that pulls: an end of it, or all of it to another place, where what lies there makes room. */
export function holdMarked({ song, marked, end, copy, from, xOf, tickAt, trackAt, drag, press }: Hold): void {
    const context = useEditingContextStore.getState();
    const mark = (timeRange: Stretch) => context.setSelection('arrangement', { timeRange });
    context.beginSelectionOp('arrangement');
    if (end) {
        const other = end === 'start' ? marked.toTick : marked.fromTick;
        drag(({ x }) => {
            const at = Math.abs(x - from.x) < 1 ? (end === 'start' ? marked.fromTick : marked.toTick) : tickAt(x, other);
            mark({ ...marked, fromTick: Math.min(at, other), toTick: Math.max(at, other) });
        }, (kept) => {
            if (!kept) return context.abortSelectionOp('arrangement');
            context.commitSelectionOp('arrangement');
            pointAt(useEditingContextStore.getState().viewports.arrangement.selection.timeRange?.fromTick ?? marked.fromTick);
        });
        return;
    }
    const store = useArrangementStore.getState();
    const order = song.tracks.map((track) => track.id ?? track.ref);
    const pressed = order.indexOf(trackAt(from.y) ?? '');
    const mint = sameIds();
    let gesture: number | null = null;
    let [by, lanes] = [0, 0];
    const show = ({ x, y }: Place) => {
        if (gesture === null) {
            if (Math.hypot(x - from.x, y - from.y) < POINTER_DRAG_THRESHOLD_PX) return;
            gesture = store.beginGesture(copy ? 'Copy a part of the song' : 'Move a part of the song');
        }
        const over = order.indexOf(trackAt(y) ?? '');
        const goes = over < 0 || pressed < 0 ? lanes : over - pressed;
        const fits = lanesDown(song, marked, goes) !== undefined;
        const next = [Math.max(0, tickAt(xOf(marked.fromTick) + x - from.x)) - marked.fromTick, fits ? goes : lanes] as const;
        if (next[0] === by && next[1] === lanes) return;
        [by, lanes] = next;
        store.previewGesture(carried(song, marked, by, lanes, copy, mint()));
        mark({ ...movedBy(marked, by), trackIds: lanesDown(song, marked, lanes)! });
    };
    drag(show, (kept) => {
        if (gesture !== null && kept && (by || lanes)) store.commitGesture(gesture); else if (gesture !== null) store.abortGesture();
        if (kept && gesture === null) press();
        if (kept) context.commitSelectionOp('arrangement'); else context.abortSelectionOp('arrangement');
    });
}

/**
 * The line of a clip's level under a hand, where a part of the song is marked: only
 * what is marked gets louder or quieter, all of it by as much. `height` is what the
 * line goes up and down in, and `gain` what it says.
 */
export function pullMarkedLevel({ song, marked, gain, height, from, drag, pulling }: Pick<Hold, 'song' | 'marked' | 'from' | 'drag'> & { gain: number; height: number; pulling: (on: boolean) => void }): void {
    const store = useArrangementStore.getState();
    const context = useEditingContextStore.getState();
    const mint = sameIds();
    let gesture: number | null = null;
    // Escape takes the hand off the line, and leaves what is marked.
    context.beginSelectionOp('arrangement');
    context.setSnapIndicatorTick(null);
    let [place, y, now] = [gainHeight(gain), from.y, gain];
    drag((at) => {
        if (gesture === null) {
            if (Math.abs(at.y - from.y) < POINTER_DRAG_THRESHOLD_PX) return;
            gesture = store.beginGesture('Level of a part');
            pulling(true);
        }
        place += (y - at.y) / height * (at.fine ? 0.1 : 1);
        y = at.y;
        const next = gainAt(place, height, at.fine);
        if (next === now) return;
        now = next;
        store.previewGesture(now === gain ? [] : levelled(song, marked, (own) => movedInDb(own, gain, now), mint()));
    }, (kept) => {
        pulling(false);
        if (gesture !== null && kept && now !== gain) store.commitGesture(gesture); else if (gesture !== null) store.abortGesture();
        if (kept) context.commitSelectionOp('arrangement'); else context.abortSelectionOp('arrangement');
    });
}
