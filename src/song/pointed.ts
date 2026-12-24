/**
 * Play starts where you point.
 *
 * A press on the timeline, in a lane, on a clip or along a stretch of time, puts the
 * playhead there, as in every program for music. A song that plays is not thrown off by
 * it: only the place it goes back to with Stop moves, and what is pasted lands there.
 */

import { useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';

/** As long as two presses can lie apart and still be one double press. */
const DOUBLE_MS = 600;

/** Where the playhead was put before the last press, or before the first of two quick ones. */
let before = 0;
let pressedAt = -DOUBLE_MS;

const put = (tick: number): void => {
    const store = useArrangementStore.getState();
    if (tick === store.playOriginTick) return;
    if (!store.isPlaying) return store.seek(tick);
    // Play has only just been said: where it begins is no longer anybody's to move.
    if (store.transportPending === null) useArrangementStore.setState({ playOriginTick: tick });
};

export function pointAt(tick: number): void {
    const now = performance.now();
    if (now - pressedAt > DOUBLE_MS) before = useArrangementStore.getState().playOriginTick;
    pressedAt = now;
    put(tick);
    // Play goes on from here, and the view with it.
    if (!useArrangementStore.getState().isPlaying) useEditingContextStore.setState({ followPlayhead: true });
}

/** That was a double press, which means something else: the playhead goes back to where it was. */
export function pointBack(): void {
    if (performance.now() - pressedAt <= DOUBLE_MS) put(before);
}
