/**
 * How loud the song is all along, as its master says it (`audio.master`): each
 * place is known once it was played, and stays until it is played again. How
 * loud it will be with the master turned up or down is worked out from that, so
 * the picture goes with the hand; played again, it is what was heard.
 */

import { useCoreRuntime } from '../../core/coreRuntime';
import { tempoAt } from '../../song/tempoMap';
import { useArrangementStore } from '../../store/arrangementStore';
import { registerTimelineFrameWriter } from './sharedAnimationFrame';

/** So many places in a quarter note. */
const PARTS = 8;
/** The engine says how loud the last 0.4 seconds were: that is how loud it was in the middle of them. */
const LATE_MS = 200;
/** This and under is silence, in LUFS. */
export const SILENT = -70;
/** How much softer a song is for each decibel its peaks are held down: they are not all of it. */
const FELT = 0.5;

/** What the master is set to, in decibels. */
export interface Setting {
    gain: number;
    ceiling: number;
}

/** What was heard at one place: how loud, in LUFS, the loudest sample before the ceiling, in decibels, and what the master was set to. */
interface Heard extends Setting {
    lufs: number;
    peak: number;
}

/** One song's loudness, by place, each so many ticks long. */
export interface Loudness {
    ticks: number;
    at: Array<Heard | undefined>;
}

export const emptyLoudness = (ppq: number): Loudness => ({ ticks: Math.max(1, Math.round(ppq / PARTS)), at: [] });

/** Put down what is heard on the way from `from` to `to`, in ticks. A jump of the playhead is no way that was played. */
export function hearAt({ ticks, at }: Loudness, from: number | undefined, to: number, heard: Heard): void {
    const last = Math.floor(to / ticks);
    if (last < 0) return;
    const played = from !== undefined && to >= from && to - from < 4 * ticks * PARTS;
    const first = played ? Math.max(0, Math.floor(from / ticks)) : last;
    for (let place = first; place <= last; place++) {
        // The place the playhead is still in holds the loudest peak it passed.
        const before = played && place === first ? at[place] : undefined;
        at[place] = before?.gain === heard.gain ? { ...heard, peak: Math.max(before.peak, heard.peak) } : heard;
    }
}

/** How many decibels the ceiling takes at a place, with the master set so. */
export const heldDown = ({ peak, gain }: Heard, to: Setting): number => Math.max(0, peak + to.gain - gain - to.ceiling);

/** How loud a place is with the master set so. */
export const loudWith = (heard: Heard, to: Setting): number =>
    (heard.lufs <= SILENT ? SILENT : heard.lufs + to.gain - heard.gain - FELT * (heldDown(heard, to) - heldDown(heard, heard)));

/**
 * How loud the song is as a whole with the master set so, in LUFS: the mean of
 * what was heard, without the silence and without what is far under the rest
 * (ITU-R BS.1770). Undefined before anything was heard.
 */
export function wholeLoudness({ at }: Loudness, to: Setting): number | undefined {
    const parts = at.flatMap((heard) => (heard ? [loudWith(heard, to)] : []));
    const mean = (over: number) => {
        const counted = parts.filter((lufs) => lufs > over);
        return counted.length ? 10 * Math.log10(counted.reduce((sum, lufs) => sum + 10 ** (lufs / 10), 0) / counted.length) : undefined;
    };
    const all = mean(SILENT);
    return all === undefined ? undefined : mean(all - 10);
}

/** Listen to the master `node` while the song plays, and call `changed` in each frame that heard something. */
export function listenToSong(node: string, loudness: Loudness, setting: () => Setting, changed: () => void): () => void {
    const { hub } = useCoreRuntime.getState();
    if (!hub) return () => undefined;
    // An output is said for as long as someone listens to it.
    const offs = ['loudness', 'peak'].map((port) => hub.subscribe(`${node}.${port}`, () => undefined));
    let last: number | undefined;
    offs.push(registerTimelineFrameWriter(() => {
        const { arrangement, currentTick, isPlaying } = useArrangementStore.getState();
        const [lufs, peak] = [hub.get(`${node}.loudness`), hub.get(`${node}.peak`)];
        if (!isPlaying || !arrangement || lufs === undefined || peak === undefined) {
            last = undefined;
            return;
        }
        const at = currentTick() - (LATE_MS / 60_000) * tempoAt(arrangement, currentTick()) * loudness.ticks * PARTS;
        hearAt(loudness, last, at, { lufs: Number(lufs), peak: Number(peak), ...setting() });
        last = at;
        changed();
    }));
    return () => offs.forEach((off) => off());
}
