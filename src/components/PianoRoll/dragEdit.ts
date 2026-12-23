import type { PointerEvent as ReactPointerEvent } from 'react';
import type { Verb } from '../../song/verbs';
import { useArrangementStore } from '../../store/arrangementStore';
import { scrollAtEdge } from '../Arrangement/edgeScroll';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX, type GestureSurface } from '../Arrangement/pointerGestureLifetime';

/** Where the hand is, and the keys it holds down now. */
type Hand = Pick<PointerEvent, 'clientX' | 'clientY' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey'>;

/** Take the pointer to this element, where there is one to take. */
export function capture(event: ReactPointerEvent): void {
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* The window's listeners finish it. */ }
}

/**
 * A press on something of the song that may become a drag. Until the hand has
 * moved a little it is only a press, so a click never shifts a note that was
 * played beside the grid. From then on every move shows the edit, and letting
 * go makes it one step of undo; Escape takes it back.
 */
export function dragEdit(event: ReactPointerEvent, { label, after = POINTER_DRAG_THRESHOLD_PX, on = 'pianoroll', edit, end }: {
    label: string;
    on?: GestureSurface;
    /** How far the hand moves first; 0 for what answers the press itself. */
    after?: number;
    edit: (at: Hand) => Verb[];
    end?: (how: { dragged: boolean; kept: boolean }) => void;
}): void {
    const { pointerId, clientX, clientY } = event;
    let gesture: number | null = null;
    const show = (at: Hand) => {
        gesture ??= useArrangementStore.getState().beginGesture(label);
        useArrangementStore.getState().previewGesture(edit(at));
    };
    const finish = (kept: boolean) => {
        release();
        if (gesture !== null) {
            if (kept) useArrangementStore.getState().commitGesture(gesture);
            else useArrangementStore.getState().abortGesture();
        }
        end?.({ dragged: gesture !== null, kept });
    };
    const release = ownPointerGesture(pointerId, {
        move: (native) => { if (gesture !== null || Math.hypot(native.clientX - clientX, native.clientY - clientY) >= after) show(native); },
        commit: () => finish(true),
        abort: () => finish(false),
    }, on, scrollAtEdge(event, 'x'));
    capture(event);
    if (after === 0) show(event);
}
