import { useArrangementStore } from '../store/arrangementStore';
import { useEditingContextStore } from '../store/editingContextStore';

/** After files went into the song: their clips are chosen, and what could not be read is said by the transport. */
export function broughtIn({ clipIds, problems }: { clipIds: string[]; problems: string[] }): void {
    if (problems.length) useArrangementStore.setState({ transportError: problems.join('; ') });
    if (clipIds.length) useEditingContextStore.getState().setSelection('arrangement', { clipIds });
}
