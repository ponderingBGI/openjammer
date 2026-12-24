/**
 * A new version of the page. The service worker is registered `prompt` (not
 * autoUpdate), so one never reloads the page in the middle of a set:
 *   • while the page's sound does not run it is taken by itself, and
 *   • while it runs, `Update` stands in the top bar (`WebProjectBar`) until the
 *     person takes it at a break. It is no message over the song: one that
 *     waits for a break would lie there for the whole set and take the clicks.
 * Renders nothing.
 */

import { useEffect } from 'react';
import { useServiceWorker } from '../hooks/usePWA';
import { useWebProject } from '../core/web/webProjectStore';

/** A page that was just loaded settles first, in ms. */
const SETTLES = 1500;

export function PwaUpdatePrompt() {
    const { needRefresh, updateServiceWorker } = useServiceWorker();
    const sounding = useWebProject((s) => s.sounding);

    useEffect(() => {
        if (!needRefresh) return undefined;
        if (!sounding) {
            const timer = setTimeout(updateServiceWorker, SETTLES);
            return () => clearTimeout(timer);
        }
        useWebProject.setState({ update: updateServiceWorker });
        return () => useWebProject.setState({ update: null });
    }, [needRefresh, sounding, updateServiceWorker]);

    return null;
}
