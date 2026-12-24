/**
 * The projects a person can go to from this one, for the songs' sheets and
 * the field: those opened lately, and the examples to begin from.
 */

import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inDesktopCore, inWebCore } from '../../core/coreSwitch';
import { DESKTOP_STARTERS, desktopProjects, newDesktopStarter, openRecentDesktopProject, type DesktopProjects } from '../../core/desktopBridge';
import { goesOnAlone, goToSong, useSetList, type SetSong } from '../../core/setList';
import { putAway, takeBack, usePutAway } from '../../core/putAway';
import { exampleTitle, useWebProject } from '../../core/web/webProjectStore';
import { notOpened, opened } from './newProjectDialog';

export interface OtherProject {
    id: string;
    name: string;
    /** False when it did not open, which has been said. */
    open: () => Promise<boolean>;
}

/** One of the person's own, which can go. */
export interface KeptProject extends OtherProject {
    /** Off the songs, until it is brought back; false when it stays, which has been said. */
    throwAway: () => Promise<boolean>;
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
    // Its folder was opened again: it is one of the songs again.
    useEffect(() => { if (desktop && served) takeBack(served); }, [desktop, served]);
    return list;
}

// A project that was pressed and cannot be played says so, from whichever door it was opened: also
// where the top bar with its set is not shown. One that was only made ready says it on its button.
useSetList.subscribe(({ failed }, before) => {
    if (failed?.pressed && failed !== before.failed) notOpened(new Error(failed.why));
});

/** Open a project that is kept here: without a silence, where an engine runs that can go on to it. */
export function openProject(project: SetSong): Promise<boolean> {
    if (!goesOnAlone()) return opened(openRecentDesktopProject(project.id));
    goToSong(project);
    return Promise.resolve(true);
}

/** The projects opened lately, the last first, without the one that is open. */
export function useOtherProjects(): KeptProject[] {
    const desktop = useDesktopProjects();
    const served = useCoreRuntime((s) => s.engine?.patch);
    const recent = useWebProject((s) => s.recent);
    const actions = useWebProject((s) => s.actions);
    const away = usePutAway((s) => s.away);
    return useMemo(() => {
        if (inWebCore()) return actions ? recent.map(({ id, name }) => ({ id, name, open: () => opened(actions.open(id)), throwAway: () => gone(name, actions.throwAway(id)) })) : [];
        return (desktop?.recent ?? []).filter(({ patch }) => patch !== served && !away.some(({ id }) => id === patch)).map(({ name, patch }) => ({
            id: patch,
            name,
            open: () => openProject({ id: patch, name }),
            throwAway: async () => {
                putAway({ id: patch, name });
                return true;
            },
        }));
    }, [desktop, served, recent, actions, away]);
}

const gone = (name: string, going: Promise<void>) => going.then(() => true, (error: unknown) => {
    toast.error(`${name} stays`, { description: error instanceof Error ? error.message : String(error) });
    return false;
});

/** Those thrown away, the last first, each with the way back. */
export function useThrownProjects(): { id: string; name: string; bringBack: () => void }[] {
    const thrown = useWebProject((s) => s.thrown);
    const actions = useWebProject((s) => s.actions);
    const away = usePutAway((s) => s.away);
    return useMemo(() => {
        if (inDesktopCore()) return away.map(({ id, name }) => ({ id, name, bringBack: () => takeBack(id) }));
        return actions ? thrown.map(({ id, name }) => ({ id, name, bringBack: () => { actions.bringBack(id).catch(notOpened); } })) : [];
    }, [thrown, actions, away]);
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
