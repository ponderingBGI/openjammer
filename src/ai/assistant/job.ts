/**
 * A long piece of work an assistant was handed, such as making the song
 * better by ear. It is written down as it goes, so it outlives what it runs
 * in: a page that loads again, an app that was closed, an engine that was
 * started anew. Whoever takes it up again is told what was asked and what was
 * done, and where the program keeps its conversation it goes on in that one.
 *
 * There is one at a time. What is wanted meanwhile is said to the one at work.
 */

import { create } from 'zustand';
import { useCoreRuntime } from '../../core/coreRuntime';
import type { ToolAnswer } from '../ask/runTool';

/** One thing it did. */
interface Step {
    tool: string;
    args: string;
    answer: string;
}

/** What is kept of it. */
export interface Job {
    /** The project it is about, as the engine names it. */
    song: string;
    asked: string[];
    did: Step[];
    /** What it said between two steps: what it is up to. */
    said: string[];
    began: number;
}

const KEPT = 'openjammer.assistant.job';
const REPORT = 'openjammer.assistant.job.report';
/** Past this, the oldest steps are kept by their name only: the song shows what came of them. */
const MOST_LETTERS = 40_000;
const MOST_STEPS = 400;
const LONGEST_STEP = 4_000;
const LONGEST_ANSWER = 300;
/** One nobody came back to in so long is over. */
const GOES_STALE_MS = 3 * 24 * 60 * 60_000;
/** How long before it is tried again, when the program ended in the middle. What it did in between begins the count anew. */
const TRY_AGAIN_MS = [2_000, 15_000, 60_000, 240_000];
/** So often it may end in the middle before it is left for the next start. */
const MOST_LEGS = 8;
/** An engine that is started again is back by then. */
const ENGINE_BACK_MS = 180_000;
/** A song that was open is open again by then. */
const TAKEN_UP_MS = 120_000;
/** Doing these twice does no harm. */
const READS: ReadonlySet<string> = new Set(['look', 'listen', 'read_song']);

/** The one at work, for the canvas to show. `apart`: nobody in this page waits for it. */
export const useJob = create<{ at: { who: string; touched: string[]; apart: boolean } | null }>(() => ({ at: null }));

export const songNow = (): string => useCoreRuntime.getState().engine?.patch ?? '';

export function keptJob(): Job | null {
    try {
        const job = JSON.parse(localStorage.getItem(KEPT) ?? 'null') as Job | null;
        if (!job || !Array.isArray(job.asked) || !Array.isArray(job.did) || !Array.isArray(job.said)) return null;
        return Date.now() - job.began < GOES_STALE_MS ? job : null;
    } catch {
        return null;
    }
}

function keep(job: Job): void {
    let room = MOST_LETTERS;
    const did = job.did.slice(-MOST_STEPS).reverse().map((step) => {
        room -= step.args.length + step.answer.length;
        return room > 0 ? step : { ...step, args: '', answer: '' };
    }).reverse();
    Object.assign(job, { did, said: job.said.slice(-12) });
    try {
        localStorage.setItem(KEPT, JSON.stringify(job));
    } catch {
        // No room: it goes on, and would begin with what was kept before.
    }
}

const forget = () => localStorage.removeItem(KEPT);

/** What the last one said when it was done, for who asked and was gone by then. */
export const lastReport = (): string => localStorage.getItem(REPORT) ?? '';

/** The job in words, for one that knows nothing of it. */
export function toldOf({ asked, did, said }: Job): string {
    const steps = did.map(({ tool, args, answer }) => (args || answer ? `- ${tool} ${args}\n  ${answer}` : `- ${tool}`));
    return [
        `What you were asked:\n${asked.join('\n\nAnd later:\n')}`,
        ...(did.length ? [`You are at it already. Openjammer was started again in the middle, and what you did until then is in the song. Do not begin anew: look and listen how it stands, then go on where you were.\n\nWhat you did, the oldest first:\n${steps.join('\n')}`] : []),
        ...(did.length && said.length ? [`What you said as you went:\n${said.join('\n')}`] : []),
    ].join('\n\n');
}

export const GO_ON = 'Openjammer was started again in the middle of your work. All that was answered with "Done" is in the song; what you were at when it closed may not be. This is how the song sounds now. Look how it stands, and go on where you were until it is done.';

/** One leg of it: from a start of the program until it is done, or ends. */
export interface Leg {
    /** Where it begins: `on` in its own last conversation, where that is kept. */
    on: boolean;
    /** What it is asked, by whether it knows the job already. */
    words: (knows: boolean) => string;
    run: (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>;
    said: (words: string) => void;
    /** It can be told more from now on. */
    open: (tell: (words: string, sound: string) => void) => void;
    signal: AbortSignal;
}

let current: { done: Promise<string | null>; tell: (words: string, sound: string) => void; stop: () => void } | null = null;

/** The person stops it: nothing takes it up again. */
export const stopJob = (): void => current?.stop();

/** The end of the one at work, and of one that is about to be taken up again; null where there is none. */
export async function jobDone(): Promise<{ words: string | null } | null> {
    for (const until = Date.now() + TAKEN_UP_MS; !current && keptJob() && Date.now() < until; ) await new Promise((resolve) => setTimeout(resolve, 200));
    return current ? { words: await current.done } : null;
}

async function engineBack(signal: AbortSignal): Promise<void> {
    const isUp = () => !['connecting', 'retrying', 'closed'].includes(useCoreRuntime.getState().status);
    if (isUp() || signal.aborted) return;
    await new Promise<void>((resolve) => {
        const end = () => {
            clearTimeout(timer);
            off();
            signal.removeEventListener('abort', end);
            resolve();
        };
        signal.addEventListener('abort', end);
        const timer = setTimeout(end, ENGINE_BACK_MS);
        const off = useCoreRuntime.subscribe(() => isUp() && end());
    });
}

const STOPPED: ToolAnswer = { ok: false, text: 'This was not done: the person stopped you.' };

/** Carries out a tool, over a start of the engine, and nothing more once it is stopped. */
async function steady(run: Leg['run'], name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolAnswer> {
    await engineBack(signal);
    if (signal.aborted) return STOPPED;
    let away = false;
    const off = useCoreRuntime.subscribe(({ status }) => (away ||= status === 'retrying' || status === 'closed'));
    const did = await run(name, args).finally(off);
    if (did.ok || !away) return did;
    await engineBack(signal);
    if (!signal.aborted && READS.has(name)) return run(name, args);
    return { ...did, text: `${did.text}\nThe engine was started again in the middle of this. \`look\` whether it was done before you do it again.` };
}

/**
 * Takes a job on, or up again with `kept`, and sees it through: resolves to
 * what was said at the end, null when it was stopped or nobody could do it.
 * With one at work already, that one is told `asked`.
 */
export function takeOn(
    who: string,
    { asked, sound, run, kept }: { asked: string; sound: string; run: Leg['run']; kept?: Job },
    leg: (leg: Leg) => Promise<string | null>,
    signal?: AbortSignal,
): Promise<string | null> {
    if (current) {
        const job = keptJob();
        if (job) keep({ ...job, asked: [...job.asked, asked] });
        current.tell(`The person wants this besides, or instead where it says so. Take it into what you are at:\n${asked}`, sound);
        return current.done;
    }
    const job: Job = kept ?? { song: songNow(), asked: [asked], did: [], said: [], began: Date.now() };
    const stopped = new AbortController();
    let over = false;
    const early: Array<[string, string]> = [];
    let tell = (words: string, heard: string): void => void early.push([words, heard]);
    const stop = () => stopped.abort();
    signal?.addEventListener('abort', stop);
    if (signal?.aborted) stop();
    const change = (more: (now: Job) => Partial<Job>) => {
        if (over || stopped.signal.aborted) return;
        // What was wanted meanwhile was written by who said it.
        const now = keptJob() ?? job;
        Object.assign(job, now, more(now));
        keep(job);
    };
    keep(job);
    if (!kept) localStorage.removeItem(REPORT);
    useJob.setState({ at: { who, touched: [], apart: !signal } });

    const through = async (): Promise<string | null> => {
        let on = kept !== undefined;
        let begun = on;
        for (let tries = 0, legs = 0; legs < MOST_LEGS && !stopped.signal.aborted; tries++, legs++) {
            let did = false;
            const words = await leg({
                on,
                words: (knows) => (knows ? GO_ON : toldOf(job)),
                signal: stopped.signal,
                said: (said) => change((now) => ({ said: [...now.said, said.slice(0, 1_000)] })),
                open: (now) => {
                    tell = now;
                    early.splice(0).forEach(([one, heard]) => now(one, heard));
                },
                run: async (name, args) => {
                    const answer = await steady(run, name, args, stopped.signal);
                    did = true;
                    change((now) => ({ did: [...now.did, { tool: name, args: (typeof args.lines === 'string' ? args.lines : JSON.stringify(args)).slice(0, LONGEST_STEP), answer: answer.text.slice(0, LONGEST_ANSWER) }] }));
                    const { at } = useJob.getState();
                    if (at && answer.touched?.length) useJob.setState({ at: { ...at, touched: [...new Set([...at.touched, ...answer.touched])] } });
                    return answer;
                },
            });
            if (words !== null) return words;
            begun ||= did;
            if (did) tries = 0;
            // A conversation that cannot be gone on in is told anew.
            on = did || !on;
            // One that never began is given up sooner: who asked waits to hear it.
            const wait = TRY_AGAIN_MS[tries < 2 || begun ? tries : TRY_AGAIN_MS.length];
            if (wait === undefined) return null;
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, wait);
                stopped.signal.addEventListener('abort', () => (clearTimeout(timer), resolve()));
            });
        }
        return null;
    };
    const done = through().then((words) => {
        over = true;
        // One that nobody could finish stays for the next start.
        if (words !== null || stopped.signal.aborted) forget();
        if (words !== null) localStorage.setItem(REPORT, words);
        return stopped.signal.aborted ? null : words;
    }).finally(() => {
        signal?.removeEventListener('abort', stop);
        current = null;
        useJob.setState({ at: null });
    });
    current = { done, tell: (words, heard) => tell(words, heard), stop };
    return done;
}
