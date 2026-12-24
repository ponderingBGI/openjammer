/**
 * The projects a person can go to from this one, for the songs' sheets and
 * the field: those opened lately, and the examples to begin from.
 */

import { useEffect, useMemo, useState } from 'react';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { DESKTOP_STARTERS, desktopProjects, newDesktopStarter, openRecentDesktopProject, type DesktopProjects } from '../../core/desktopBridge';
import { goesOnAlone, goToSong, useSetList, type SetSong } from '../../core/setList';
import { exampleTitle, useWebProject } from '../../core/web/webProjectStore';
import { notOpened, opened } from './newProjectDialog';

export interface OtherProject {
    id: string;
    name: string;
    /** False when it did not open, which has been said. */
    open: () => Promise<boolean>;
}

/** What the desktop app remembers of the projects it served; null elsewhere, and until it answers. */
export function useDesktopProjects(): DesktopProjects | null {
    const desktop = inDesktopCore();
    const served = useCoreRuntime((s) => s.engine?.patch);
    // The app records a project as recent when it runs (before it says so), so the list is read again then.
    const state = useCoreRuntime((s) => s.engine?.state);
    const [list, setList] = useState<DesktopProjects | null>(null);
    useEffect(() => {
        if (!desktop) return;
        let live = true;
        desktopProjects()
            .then((next) => { if (live) setList(next); })
            .catch(() => { if (live) setList(null); });
        return () => { live = false; };
    }, [desktop, served, state]);
    return list;
}

// A project that was pressed and cannot be played says so, from whichever door it was opened: also
// where the top bar with its set is not shown. One that was only made ready says it on its button.
useSetList.subscribe(({ failed }, before) => {
    if (failed?.pressed && failed !== before.failed) notOpened(new Error(failed.why));
});

/** Open a project of this computer: without a silence, where an engine runs that can go on to it. */
function openProject(project: SetSong): Promise<boolean> {
    if (!goesOnAlone()) return opened(openRecentDesktopProject(project.id));
    goToSong(project);
    return Promise.resolve(true);
}

/** The projects opened lately, the last first, without the one that is open. */
export function useOtherProjects(): OtherProject[] {
    const desktop = useDesktopProjects();
    const served = useCoreRuntime((s) => s.engine?.patch);
    const recent = useWebProject((s) => s.recent);
    const actions = useWebProject((s) => s.actions);
    return useMemo(() => {
        if (inWebCore()) return actions ? recent.map(({ id, name }) => ({ id, name, open: () => opened(actions.open(id)) })) : [];
        return (desktop?.recent ?? []).filter(({ patch }) => patch !== served).map(({ name, patch }) => ({
            id: patch,
            name,
            open: () => openProject({ id: patch, name }),
        }));
    }, [desktop, served, recent, actions]);
}

/** The examples a new project can begin from. */
export function useExamples(): OtherProject[] {
    const examples = useWebProject((s) => s.examples);
    const actions = useWebProject((s) => s.actions);
    return useMemo(() => {
        if (inDesktopCore()) return DESKTOP_STARTERS.map((id) => ({ id, name: exampleTitle(id), open: () => opened(newDesktopStarter(id)) }));
        return (inWebCore() && actions ? examples : []).map((id) => ({
            id,
            name: exampleTitle(id),
            open: () => opened(actions!.createFrom(id)),
        }));
    }, [examples, actions]);
}
