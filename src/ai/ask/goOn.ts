/** Takes up again the work an assistant was at when Openjammer closed, once the song it was about is open. */

import { useCoreRuntime } from '../../core/coreRuntime';
import { useArrangementStore } from '../../store/arrangementStore';
import { borrowHands } from '../assistant/ears';
import { keptJob, songNow } from '../assistant/job';
import { mendingOf, runAskTool } from './runTool';

/** The song is there as it was, so what is done to it now is done to all of it. */
const isOpen = (song: string): boolean => useCoreRuntime.getState().status === 'live' && songNow() === song && !!useArrangementStore.getState().arrangement?.tracks.length;

/** Resolves when `song` is open. */
function whenOpen(song: string): Promise<void> {
    return new Promise((resolve) => {
        const offs: Array<() => void> = [];
        const look = () => {
            if (!isOpen(song)) return;
            offs.forEach((off) => off());
            resolve();
        };
        offs.push(useCoreRuntime.subscribe(look), useArrangementStore.subscribe(look));
        look();
    });
}

let waiting = false;

export async function goOnWithJob(): Promise<void> {
    const job = keptJob();
    if (!job || waiting) return;
    waiting = true;
    await whenOpen(job.song);
    const work = async () => {
        const { binding } = useCoreRuntime.getState();
        const kept = keptJob();
        if (!binding || !kept) return;
        await binding.idle();
        const place = { label: 'The producer' };
        const heard = await runAskTool('listen', {}, place);
        if (!heard.sound) return;
        await borrowHands({ ...heard.sound, mend: mendingOf(binding, kept.asked.at(-1) ?? '', place), kept });
    };
    // Two pages of one song: one of them does it.
    if (navigator.locks) await navigator.locks.request('openjammer.job', { ifAvailable: true }, (lock) => (lock ? work() : undefined));
    else await work();
}
