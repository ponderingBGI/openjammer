/** The songs kept here, those of the set first and in its order, else the open one first; and what a new one can begin from. */

import { useMemo } from 'react';
import { useCoreRuntime } from '../../core/coreRuntime';
import { patchName } from '../../core/coreStatusView';
import { inWebCore } from '../../core/coreSwitch';
import { isPatch, useSetList, type SetSong } from '../../core/setList';
import type { LookedAt } from '../../core/sheetLook';
import { useWebProject } from '../../core/web/webProjectStore';
import { requestNewProject } from '../Shell/newProjectDialog';
import { openProject, useExamples, useOtherProjects } from '../Shell/otherProjects';

export interface SongSheet {
    id: string;
    name: string;
    /** What is on it. The open one is there itself; a new one has nothing. */
    look?: LookedAt;
    /** Open it; false when it did not open, which has been said. */
    open?: () => Promise<boolean>;
    /** Off the table; false when it stays, which has been said. */
    throwAway?: () => Promise<boolean>;
    /** As the set knows it. */
    inSet?: SetSong;
}

/** What a page begins its first project from is what a new one is. */
const PLAIN = 'start';

export function useSongs(): {
    songs: SongSheet[];
    /** How many of them are the set: the first ones. */
    set: number;
    fresh: SongSheet[];
} {
    const kept = useWebProject((state) => state.name);
    const id = useWebProject((state) => state.id);
    const order = useSetList((state) => state.songs);
    const served = useCoreRuntime((state) => state.engine?.patch);
    const others = useOtherProjects();
    const examples = useExamples();
    return useMemo(() => {
        const plays = (inWebCore() ? id : served) ?? null;
        const name = (inWebCore() ? kept : patchName(served ?? '').replace(/\.oj$/, '')) || 'Untitled';
        const now: SongSheet = { id: 'now', name, inSet: plays ? { id: plays, name } : undefined };
        const loose = others.map(({ id, name, open, throwAway }): SongSheet => ({ id, name, open, throwAway, look: { project: id }, inSet: { id, name } }));
        const set = order.flatMap((song): SongSheet[] => {
            if (isPatch(song, plays)) return [{ ...now, inSet: song }];
            const lies = loose.find(({ id }) => isPatch(song, id));
            if (lies) return [{ ...lies, inSet: song }];
            // One the app has forgotten is still in the set. A page has no other place for one.
            return inWebCore() ? [] : [{ id: song.id, name: song.name, open: () => openProject(song), look: { project: song.id }, inSet: song }];
        });
        return {
            songs: [...set, ...[now, ...loose].filter((song) => !set.some(({ id }) => id === song.id))],
            set: set.length,
            fresh: [
                { id: 'new', name: 'New', open: requestNewProject },
                ...examples.filter(({ id }) => id !== PLAIN).map(({ id, name, open }) => ({ id: `example ${id}`, name, open, look: { example: id } })),
            ],
        };
    }, [kept, id, order, served, others, examples]);
}
