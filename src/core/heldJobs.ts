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

export const useHeldJobs = create<HeldJobs>(() => ({ known: kept(), held: [], asking: null, refused: null }));

function know(known: string[]): void {
    useHeldJobs.setState({ known });
    try {
        localStorage.setItem(KEPT, JSON.stringify(known));
    } catch {
        // No storage: it is offered again when it stops the sound again.
    }
}

const nameOf = (timer: string) => timer.replace(/\.timer$/, '');

/** Ask the app what is held back: a page loaded again does not know. */
export async function readHeldJobs(): Promise<void> {
    const timers = await tauriBridge()?.invoke<string[]>('jobs_held').catch(() => []);
    if (timers) useHeldJobs.setState({ held: timers.map(nameOf) });
}

/** Hold a job back until the app closes. */
export async function holdJob(job: string): Promise<void> {
    const bridge = tauriBridge();
    if (!bridge || useHeldJobs.getState().asking) return;
    useHeldJobs.setState({ asking: job, refused: null });
    try {
        await bridge.invoke('job_hold', { timer: `${job}.timer` });
        const { known, held } = useHeldJobs.getState();
        know([...new Set([...known, job])]);
        useHeldJobs.setState({ held: [...new Set([...held, job])] });
    } catch (error) {
        useHeldJobs.setState({ refused: { job, why: String(error) } });
    } finally {
        useHeldJobs.setState({ asking: null });
    }
}

/** No longer offer to hold a job back. */
export function forgetJob(job: string): void {
    know(useHeldJobs.getState().known.filter((name) => name !== job));
}
