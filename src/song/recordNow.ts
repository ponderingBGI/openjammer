import { useArrangementStore } from '../store/arrangementStore';
import { beginSong } from './beginSong';

/**
 * Record, whatever is there: with no song it starts one, with no track armed
 * it arms the first. Pressed while recording, it ends the take.
 */
export function recordNow(): void {
    const store = useArrangementStore.getState();
    if (!store.isRecording && store.armedTrackIds.length === 0) {
        const first = beginSong().tracks[0]!;
        if (!store.armTrack(first.id ?? first.ref, true).ok) return;
    }
    void useArrangementStore.getState().record();
}
