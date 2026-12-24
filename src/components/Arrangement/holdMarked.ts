import { isGroup } from '../../song/groups';
import { pointAt } from '../../song/pointed';
import { carried, movedBy, type Stretch } from '../../song/stretch';
import type { Arrangement } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';

interface Place { x: number; y: number }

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
    drag: (show: (at: Place) => void, end: (kept: boolean) => void) => void;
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
    const rows = marked.trackIds.map((id) => order.indexOf(id));
    const pressed = order.indexOf(trackAt(from.y) ?? '');
    /** Each try makes the same clips, so what is drawn of them stays. */
    const ids: Record<string, string> = {};
    let gesture: number | null = null;
    let [by, lanes] = [0, 0];
    const show = ({ x, y }: Place) => {
        if (gesture === null) {
            if (Math.hypot(x - from.x, y - from.y) < POINTER_DRAG_THRESHOLD_PX) return;
            gesture = store.beginGesture(copy ? 'Copy a part of the song' : 'Move a part of the song');
        }
        const over = order.indexOf(trackAt(y) ?? '');
        const goes = over < 0 || pressed < 0 ? lanes : over - pressed;
        const fits = rows.every((row) => song.tracks[row + goes] && !isGroup(song.tracks, order[row + goes]!));
        const next = [Math.max(0, tickAt(xOf(marked.fromTick) + x - from.x)) - marked.fromTick, fits ? goes : lanes] as const;
        if (next[0] === by && next[1] === lanes) return;
        [by, lanes] = next;
        const minted: Record<string, number> = {};
        const mint = (prefix: string) => (ids[`${prefix}${(minted[prefix] = (minted[prefix] ?? 0) + 1)}`] ??= store.mintId(prefix));
        store.previewGesture(carried(song, marked, by, lanes, copy, mint));
        mark({ ...movedBy(marked, by), trackIds: rows.map((row) => order[row + lanes]!) });
    };
    drag(show, (kept) => {
        if (gesture !== null && kept && (by || lanes)) store.commitGesture(gesture); else if (gesture !== null) store.abortGesture();
        if (kept && gesture === null) press();
        if (kept) context.commitSelectionOp('arrangement'); else context.abortSelectionOp('arrangement');
    });
}
