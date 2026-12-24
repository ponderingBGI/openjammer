/** The songs kept here, the open one first, and what a new one can begin from. */

import { useMemo } from 'react';
import { useCoreRuntime } from '../../core/coreRuntime';
import { patchName } from '../../core/coreStatusView';
import { inWebCore } from '../../core/coreSwitch';
import type { LookedAt } from '../../core/sheetLook';
import { useWebProject } from '../../core/web/webProjectStore';
import { requestNewProject } from '../Shell/newProjectDialog';
import { useExamples, useOtherProjects } from '../Shell/otherProjects';

export interface SongSheet {
    id: string;
    name: string;
    /** What is on it. The open one is there itself; a new one has nothing. */
    look?: LookedAt;
    /** Open it; false when it did not open, which has been said. */
    open?: () => Promise<boolean>;
    /** Off the table; false when it stays, which has been said. */
    throwAway?: () => Promise<boolean>;
}

/** What a page begins its first project from is what a new one is. */
const PLAIN = 'start';

export function useSongs(): { now: SongSheet; others: SongSheet[]; fresh: SongSheet[] } {
    const kept = useWebProject((state) => state.name);
    const served = useCoreRuntime((state) => state.engine?.patch);
    const others = useOtherProjects();
    const examples = useExamples();
    return useMemo(() => ({
        now: { id: 'now', name: (inWebCore() ? kept : patchName(served ?? '').replace(/\.oj$/, '')) || 'Untitled' },
        others: others.map(({ id, name, open, throwAway }) => ({ id, name, open, throwAway, look: { project: id } })),
        fresh: [
            { id: 'new', name: 'New', open: requestNewProject },
            ...examples.filter(({ id }) => id !== PLAIN).map(({ id, name, open }) => ({ id: `example ${id}`, name, open, look: { example: id } })),
        ],
    }), [kept, served, others, examples]);
}
