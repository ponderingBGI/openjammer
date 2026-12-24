import { useArrangementStore } from '../store/arrangementStore';

/** A note the engine records now, as its lane draws it until the take is in the song. */
export interface TakenNote {
    trackId: string;
    pitch: number;
    /** The key that is held, where that is not the note it plays. */
    key?: number;
    tick: number;
    /** Where its key went up; none while it is held. */
    endTick?: number;
}

/** So much earlier than the last note, one begins the next round of a loop. */
const ROUND = 240;

/** The key `key` goes down at `tick`, and these armed tracks record the note it plays. */
export function takenDown(trackIds: readonly string[], pitch: number, tick: number, key = pitch): void {
    const { ghostNotes } = useArrangementStore.getState();
    // The round before is a take in the song by now.
    const before = ghostNotes.some((note) => note.tick > tick + ROUND) ? [] : ghostNotes;
    useArrangementStore.setState({ ghostNotes: [...before, ...trackIds.map((trackId) => ({ trackId, pitch, ...(key !== pitch && { key }), tick }))] });
}

/** The key is up again, or, without a `key`, all of them are. */
export function takenUp(key: number | null, tick: number): void {
    const { ghostNotes } = useArrangementStore.getState();
    const held = (note: TakenNote) => note.endTick === undefined && (key === null || (note.key ?? note.pitch) === key);
    if (ghostNotes.some(held)) useArrangementStore.setState({ ghostNotes: ghostNotes.map((note) => (held(note) ? { ...note, endTick: Math.max(note.tick, tick) } : note)) });
}
