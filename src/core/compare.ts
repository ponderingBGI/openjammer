/**
 * A finished song to compare the own one with. It is a track that stands
 * beside the song (`aside`), so it is moved, cut and undone as any other, and
 * its sound goes into the master, past all that is done to the song there. The
 * master makes it as loud as the song, for the louder of two always seems the
 * better one, and lets one of the two be heard.
 *
 * Which one is no edit of the song: it is no step of undo, and an export is
 * always of the own one.
 */

import { dropSounds, useArrangementStore, type SoundDrop } from '../store/arrangementStore';
import { graphToday } from '../steps/look';
import { useGraphStore } from '../store/graphStore';
import type { Arrangement, ArrangementTrack } from '../song/types';
import { useCoreRuntime } from './coreRuntime';
import { songId } from './coreSongNotes';
import { patchAfter } from './joins';
import { besideLines, COMPARE, MASTER } from './master';
import { CORE_KIND_KEY } from './nodeKeys';

const idOf = (track: ArrangementTrack): string => track.id ?? track.ref;

/** The track of the finished song, once there is one. */
export const besideTrack = (song: Arrangement | null | undefined): ArrangementTrack | undefined => song?.tracks.find((track) => track.aside);

type Nodes = ReturnType<typeof useGraphStore.getState>['nodes'];
/** Every lane asks at every change of the canvas: the cards are looked through once for all of them. */
let looked: { nodes: Nodes; master?: string; comparing: boolean } | undefined;
function look(nodes: Nodes): { master?: string; comparing: boolean } {
    if (looked?.nodes === nodes) return looked;
    looked = { nodes, comparing: false };
    for (const node of nodes.values()) {
        const data = node.data as Record<string, unknown>;
        if (node.parentId || data[CORE_KIND_KEY] !== MASTER) continue;
        looked = { nodes, master: node.id, comparing: Number(data[COMPARE] ?? 0) >= 0.5 };
        break;
    }
    return looked;
}

/** The song's master, a card of the canvas like any other. */
export const useMaster = (): string | undefined => useGraphStore((state) => look(state.nodes).master);

/** Whether the finished song is what is heard now. */
export const useComparing = (): boolean => useGraphStore((state) => look(state.nodes).comparing);

/** The same, asked once. */
export const isComparing = (): boolean => look(graphToday().nodes).comparing;

/** Let the finished song be heard in place of the own one, or the own one again; with no word, the other of the two. */
export async function compare(on?: boolean): Promise<void> {
    if (on === false && !isComparing()) return;
    const beside = besideTrack(useArrangementStore.getState().arrangement);
    await useCoreRuntime.getState().binding?.applyEdit(({ patch }) => {
        const master = [...patch.nodes].find(([, { kind }]) => kind === MASTER);
        if (!master) return null;
        const [id, { sets }] = master;
        const now = Number(sets.get(COMPARE) ?? 0) >= 0.5;
        const next = on ?? !now;
        // The master may have come after the song beside it.
        const lines = next && beside ? besideLines(patch, songId(idOf(beside))) : [];
        if (next && !patchAfter(patch, lines).wires.has(`${id}.against`)) return null;
        return next === now ? lines : [...lines, `set ${id}.${COMPARE} ${next ? 1 : 0}`];
    }, 'Compare', { aside: true });
}

/** Bring a finished song in, to stand beside the own one from `tick` on. Why it could not be is said where the timeline says such things. */
export async function bringBeside(sound: SoundDrop, tick = 0): Promise<void> {
    const there = besideTrack(useArrangementStore.getState().arrangement);
    const { problems } = await dropSounds(there ? idOf(there) : ([name]) => {
        const { arrangement, mintId } = useArrangementStore.getState();
        const id = mintId('track');
        return { trackIds: [id], verbs: [{ kind: 'addTrack', index: arrangement?.tracks.length ?? 0, track: { id, name: name!.replace(/\.[^.]+$/, ''), ref: id, aside: true, clips: [] } }] };
    }, tick, [sound]);
    if (problems.length) useArrangementStore.setState({ transportError: problems.join('; ') });
}
