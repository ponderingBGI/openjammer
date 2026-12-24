/**
 * The computer's own jobs that stopped the sound, and holding them back until
 * the app closes (`src-tauri/src/held_jobs.rs`, Linux only). The computer may
 * ask for the password each time, so the app never does it by itself: one
 * that was held back before is offered again, before it stops the sound.
 */

import { create } from 'zustand';
import { tauriBridge } from './desktopBridge';

const KEPT = 'oj-held-jobs';

interface HeldJobs {
    /** The jobs held back once, by name (`snapper-cleanup`), on this computer. */
    known: string[];
    /** Those held back now. */
    held: string[];
    /** Those known that run now, as the app said: one that is gone from this computer is not offered. */
    free: string[];
    /** The one being asked for now, while the computer may want the password. */
    asking: string | null;
    /** Why the last one was not held back. */
    refused: { job: string; why: string } | null;
}

function kept(): string[] {
    try {
        const names: unknown = JSON.parse(localStorage.getItem(KEPT) ?? '[]');
        return Array.isArray(names) ? names.filter((name): name is string => typeof name === 'string') : [];
    } catch {
        return [];
    }
}

export const useHeldJobs = create<HeldJobs>(() => ({ known: kept(), held: [], free: [], asking: null, refused: null }));

function know(known: string[]): void {
    useHeldJobs.setState({ known });
    try {
        localStorage.setItem(KEPT, JSON.stringify(known));
    } catch {
        // No storage: it is offered again when it stops the sound again.
    }
}

const nameOf = (timer: string) => timer.replace(/\.timer$/, '');

const timerOf = (job: string) => `${job}.timer`;

/** Ask the app what is held back: a page loaded again does not know, and after half a day a job runs again. */
export async function readHeldJobs(): Promise<void> {
    const { known } = useHeldJobs.getState();
    if (!known.length) return;
    const jobs = await tauriBridge()?.invoke<{ held: string[]; free: string[] }>('jobs_held', { known: known.map(timerOf) }).catch(() => undefined);
    // One that was let go of meanwhile is not offered.
    if (jobs) useHeldJobs.setState(({ known: now }) => ({ held: jobs.held.map(nameOf), free: jobs.free.map(nameOf).filter((name) => now.includes(name)) }));
}

/** Look every minute, as long as somebody shows it. */
export function followHeldJobs(): () => void {
    void readHeldJobs();
    const every = setInterval(() => void readHeldJobs(), 60_000);
    return () => clearInterval(every);
}

/** Hold a job back until the app closes. */
export async function holdJob(job: string): Promise<void> {
    const bridge = tauriBridge();
    if (!bridge || useHeldJobs.getState().asking) return;
    useHeldJobs.setState({ asking: job, refused: null });
    try {
        await bridge.invoke('job_hold', { timer: timerOf(job) });
        const { known, held, free } = useHeldJobs.getState();
        know([...new Set([...known, job])]);
        useHeldJobs.setState({ held: [...new Set([...held, job])], free: free.filter((name) => name !== job) });
    } catch (error) {
        useHeldJobs.setState({ refused: { job, why: String(error) } });
    } finally {
        useHeldJobs.setState({ asking: null });
    }
}

/** No longer offer to hold a job back. */
export function forgetJob(job: string): void {
    const { known, free } = useHeldJobs.getState();
    know(known.filter((name) => name !== job));
    useHeldJobs.setState({ free: free.filter((name) => name !== job) });
}
