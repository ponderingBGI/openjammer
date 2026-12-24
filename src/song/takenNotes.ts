import { useArrangementStore } from '../store/arrangementStore';

/** A note the engine records now, as its lane draws it until the take is in the song. */
export interface TakenNote {
    trackId: string;
    pitch: number;
    tick: number;
    /** Where its key went up; none while it is held. */
    endTick?: number;
}

/** So much earlier than the last note, one begins the next round of a loop. */
const ROUND = 240;

/** A key goes down at `tick` that these armed tracks record. */
export function takenDown(trackIds: readonly string[], pitch: number, tick: number): void {
    const { ghostNotes } = useArrangementStore.getState();
    // The round before is a take in the song by now.
    const before = ghostNotes.some((note) => note.tick > tick + ROUND) ? [] : ghostNotes;
    useArrangementStore.setState({ ghostNotes: [...before, ...trackIds.map((trackId) => ({ trackId, pitch, tick }))] });
}

/** The key is up again, or, without a `pitch`, all of them are. */
export function takenUp(pitch: number | null, tick: number): void {
    const { ghostNotes } = useArrangementStore.getState();
    const held = (note: TakenNote) => note.endTick === undefined && (pitch === null || note.pitch === pitch);
    if (ghostNotes.some(held)) useArrangementStore.setState({ ghostNotes: ghostNotes.map((note) => (held(note) ? { ...note, endTick: Math.max(note.tick, tick) } : note)) });
}
