import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { isCoreMode } from '../../core/coreSwitch';
import { useBindingSet } from '../../keymap/useKeymap';
import { useArrangementStore } from '../../store/arrangementStore';

// The dialog (its renders, encoders and styles) is opened on demand, never
// part of first paint: it is its own chunk, kept out of the entry. It is
// fetched once the page is idle, so the first open does not wait for it; and
// it is a modal over the page, so nothing moves when it comes.
const loadExportDialog = () => import('./ExportDialog');
const ExportDialog = lazy(() => loadExportDialog().then((m) => ({ default: m.ExportDialog })));

export function ExportHost() {
    const [open, setOpen] = useState(false);
    // Mounted from the first open on, so that closing it is as before.
    const [wanted, setWanted] = useState(false);
    useEffect(() => {
        // Only a head start: if it fails (a reload or a lost network cuts it
        // short), nothing is wrong yet. The first open imports it again, and
        // that is where a failure is the page's to report.
        const warm = () => void loadExportDialog().catch(() => {});
        if (typeof window.requestIdleCallback !== 'function') {
            const timer = window.setTimeout(warm, 2_000);
            return () => window.clearTimeout(timer);
        }
        const idle = window.requestIdleCallback(warm, { timeout: 10_000 });
        return () => window.cancelIdleCallback(idle);
    }, []);
    const arrangement = useArrangementStore((state) => state.arrangement);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const requestOpen = useCallback(() => {
        if (!arrangement) {
            toast('There isn’t a song on the page yet.');
            return;
        }
        // On the core the engine renders from a snapshot while it plays on.
        if (isPlaying && !isCoreMode()) {
            toast('Stop playback before opening export.');
            return;
        }
        setWanted(true);
        setOpen(true);
    }, [arrangement, isPlaying]);
    useBindingSet(useMemo(() => ({
        id: 'export-song',
        scope: 'global' as const,
        entries: [{ actionId: 'file.export', run: () => { requestOpen(); return true; } }],
    }), [requestOpen]));
    useEffect(() => {
        window.addEventListener('openjammer:export-song', requestOpen);
        return () => window.removeEventListener('openjammer:export-song', requestOpen);
    }, [requestOpen]);
    if (!arrangement || !wanted) return null;
    return (
        <Suspense fallback={null}>
            <ExportDialog open={open} arrangement={arrangement} onClose={() => setOpen(false)} />
        </Suspense>
    );
}
