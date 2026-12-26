/**
 * The assistant that is there, between one ask and the next.
 *
 * It is one conversation: whoever asks goes on in it, by words or in a call,
 * and it knows what was said before. It stays up, so an ask need not wait for
 * a program to start, and where the app or the program was started again the
 * shell has it go on in the same one (`talks.rs`).
 *
 * It does one thing at a time. What is asked meanwhile goes to one beside it,
 * which is told what was said and is gone afterwards.
 */

import type { AskTool } from '../ask/toolbox';
import { DIALECTS, type Dialect, type Meant } from './dialects';
import { openAssistant, type FromAssistant, type Mind, type Pipe, type Program } from './shell';

/** What makes one another: who it is, how far it reaches, what it is told and what it can do. */
export interface Way {
    who: Program;
    /** The folder it works in, which has a conversation of its own; null when it has Openjammer alone. */
    folder: string | null;
    key: string;
    mind: Mind;
    instructions: string;
    tools: readonly AskTool[];
}

export interface Standing {
    /** Which conversation this is, as far as the page goes: what it was asked in it, it knows. */
    name: string;
    pipe: Pipe;
    dialect: Dialect;
    /** Hear it from now on, and what it has said since it began. */
    hear: (to: (from: Exclude<FromAssistant, { line: unknown }> | { line: Record<string, unknown>; meant: Meant[] }) => void) => void;
    /** What it was told last of how things are, by what it is about. */
    told: Map<string, string>;
    /** Give it back: it waits for the next ask. Gone when it ended or was stopped in the middle of something. */
    back: (whole: boolean) => void;
}

/** The name the conversation of each program has in each folder, as the shell tells them apart, over a new start of the app too. */
const NAMED = 'openjammer.assistant.talk';
const nameOf = ({ who, folder }: Way, on: boolean): string => {
    const at = `${NAMED}.${who}${folder ? ` ${folder}` : ''}`;
    const kept = localStorage.getItem(at);
    if (on && kept) return kept;
    const name = `${who} ${crypto.randomUUID()}`;
    localStorage.setItem(at, name);
    return name;
};

let main: { key: string; level: string; busy: boolean; begun: Promise<Standing>; stop: () => void } | undefined;
/** The one before it is still ending. */
let leaving: Promise<unknown> = Promise.resolve();
let anew = false;

async function begin(way: Way, how: 'on' | 'anew' | 'aside', back: Standing['back'], stop: AbortSignal): Promise<Standing> {
    const { who, mind, instructions, tools } = way;
    const dialect = DIALECTS[who]();
    let to: Parameters<Standing['hear']>[0] | undefined;
    const before: Array<Parameters<NonNullable<typeof to>>[0]> = [];
    let settle: { up: () => void; no: (why: Error) => void } | undefined;
    const up = new Promise<void>((resolve, reject) => (settle = { up: resolve, no: reject }));
    up.catch(() => {});
    /** It may say something before the shell has given us its name. */
    const open: { pipe?: Pipe } = {};
    const early: FromAssistant[] = [];
    const take = (from: FromAssistant) => {
        const { pipe } = open;
        if (!pipe) return void early.push(from);
        if ('ended' in from) settle!.no(new Error(from.ended));
        const heard = 'line' in from ? { line: from.line, meant: dialect.hear(from.line) } : from;
        dialect.later?.().forEach(pipe.say);
        if ('meant' in heard) for (const meant of heard.meant) if ('failed' in meant) settle!.no(new Error(meant.failed));
        if (dialect.thread?.()) settle!.up();
        if (to) to(heard);
        else before.push(heard);
    };
    const pipe = await openAssistant(who, mind, instructions, tools, how, take);
    open.pipe = pipe;
    early.splice(0).forEach(take);
    if (stop.aborted) {
        void pipe.close();
        stop.throwIfAborted();
    }
    dialect.begin(instructions, tools, mind).forEach(pipe.say);
    // Codex says whether it has a thread; the others are up as they are.
    if (dialect.thread) {
        stop.addEventListener('abort', () => settle!.no(stop.reason as Error), { once: true });
        await up.catch((error: unknown) => {
            void pipe.close();
            stop.throwIfAborted();
            // What it was in is gone, or not to be read any more.
            if (pipe.on) return Promise.reject(new Gone());
            throw error;
        });
    }
    return {
        name: how === 'aside' ? '' : nameOf(way, pipe.on),
        pipe,
        dialect,
        hear: (listener) => {
            to = listener;
            before.splice(0).forEach(listener);
        },
        told: new Map(),
        back,
    };
}

class Gone extends Error {}

function stand(way: Way): NonNullable<typeof main> {
    const how = anew ? 'anew' : 'on';
    anew = false;
    const stop = new AbortController();
    const mine: NonNullable<typeof main> = {
        key: way.key,
        level: way.mind.level,
        busy: false,
        stop: () => stop.abort(),
        begun: leaving.then(() => {
            const back = (whole: boolean) => {
                mine.busy = false;
                if (main !== mine) void mine.begun.then(({ pipe }) => pipe.close());
                else if (!whole) {
                    letGo();
                    stand(way);
                } else void mine.begun.then(watch);
            };
            return begin(way, how, back, stop.signal).catch((error: unknown) => {
                if (error instanceof Gone) return begin(way, 'anew', back, stop.signal);
                throw error;
            });
        }),
    };
    /** It may end while nobody asks anything. */
    const watch = ({ hear }: Standing) => hear((from) => {
        if ('ended' in from && main === mine) main = undefined;
    });
    main = mine;
    // Why it does not start is said to who asks.
    mine.begun.then((one) => !mine.busy && watch(one), () => main === mine && !mine.busy && (main = undefined));
    return mine;
}

/** Have it stand by. */
export function ready(way: Way): void {
    if (main?.key === way.key || main?.busy) return;
    letGo();
    stand(way);
}

export function letGo(): void {
    const was = main;
    main = undefined;
    // One that is at something is closed as it is given back. One that is not up yet may never be: nobody waits for it.
    if (!was || was.busy) return;
    was.stop();
    leaving = Promise.all([leaving, was.begun.then(({ pipe }) => pipe.close(), () => {})]);
}

/**
 * The assistant, for something they want, until `signal` says that they do not
 * want it any more: one that never comes up is ended then. A call has it think
 * as long as it was begun with, so `call` begins it again where that is another.
 */
export async function take(way: Way, { signal, call }: { signal?: AbortSignal; call?: boolean } = {}): Promise<Standing> {
    signal?.throwIfAborted();
    if (main?.busy) {
        const beside: Standing = await begin(way, 'aside', () => void beside.pipe.close(), signal ?? new AbortController().signal);
        return beside;
    }
    if (main && (main.key !== way.key || (call && main.level !== way.mind.level))) letGo();
    const mine = main ?? stand(way);
    mine.busy = true;
    signal?.addEventListener('abort', mine.stop, { once: true });
    try {
        const one = await mine.begun;
        one.dialect.think?.(way.mind.level);
        return one;
    } catch (error) {
        if (main === mine) main = undefined;
        signal?.throwIfAborted();
        throw error;
    } finally {
        signal?.removeEventListener('abort', mine.stop);
    }
}

/** What was said is past: the next ask begins a new conversation. */
export function beginAnew(): void {
    anew = true;
    letGo();
}
