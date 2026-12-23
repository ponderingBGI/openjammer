import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { useBindingSet } from '../../keymap/useKeymap';
import { useArrangementStore } from '../../store/arrangementStore';
import type { Arrangement } from '../../song/types';
import { exportNow } from './exportNow';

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
    const openDialog = useCallback(() => {
        setWanted(true);
        setOpen(true);
    }, []);
    const withSong = useCallback((run: (song: Arrangement) => void) => {
        if (arrangement) run(arrangement);
        else toast('There isn’t a song on the page yet.');
    }, [arrangement]);
    const now = useCallback(() => withSong((song) => void exportNow(song, openDialog)), [withSong, openDialog]);
    useBindingSet(useMemo(() => ({
        id: 'export-song',
        scope: 'global' as const,
        entries: [{ actionId: 'file.export', run: () => { now(); return true; } }],
    }), [now]));
    useEffect(() => {
        const as = () => withSong(openDialog);
        window.addEventListener('openjammer:export-song', now);
        window.addEventListener('openjammer:export-as', as);
        return () => {
            window.removeEventListener('openjammer:export-song', now);
            window.removeEventListener('openjammer:export-as', as);
        };
    }, [now, withSong, openDialog]);
    if (!arrangement || !wanted) return null;
    return (
        <Suspense fallback={null}>
            <ExportDialog open={open} arrangement={arrangement} onClose={() => setOpen(false)} />
        </Suspense>
    );
}
