/**
 * The ears of another: a model that reads and does not hear has the person's
 * Codex listen for it, with a model that does, and is told in words. Nothing
 * of it is kept, and it can do nothing but answer.
 */

import { DIALECTS } from './dialects';
import { useModels } from './models';
import { lookForAssistants, openAssistant } from './shell';

/** The model that listens where Codex does not say which of its own can. */
const EARS = 'gpt-6.3-astra';
const LONGEST_MS = 60_000;

const TOLD = `You are the ears of a music producer's assistant, which cannot hear and works by what you tell it. You are given a sound. Say what is there and what to do about it, as an experienced producer would to a colleague: what plays, the harmony and the feel as far as you hear them, how the parts sit together (levels, low end, what covers what), how it moves over time, and the one to three changes that would help most, each with where it is. Say seconds from the start for a place. Say what you are not sure of: exact pitches and counts are easily misheard, and it has the notes in writing. If it is silent or broken, say only that. At most 150 words, plain sentences.`;

/** What a listener says of `sound`; null where there is nobody to listen. */
export async function borrowEars(sound: string, about: string, signal?: AbortSignal): Promise<string | null> {
    const { here } = await lookForAssistants();
    if (!here.includes('codex')) return null;
    const mind = { model: useModels.getState().of.codex?.find(({ hears }) => hears)?.id ?? EARS, level: 'low' };
    const dialect = DIALECTS.codex();
    return new Promise((resolve) => {
        let said = '';
        let over = false;
        let asked = false;
        const open: { pipe?: Awaited<ReturnType<typeof openAssistant>> } = {};
        const early: Parameters<Parameters<typeof openAssistant>[5]>[0][] = [];
        const end = (words: string | null) => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', stop);
            void open.pipe?.close();
            resolve(words?.trim() || null);
        };
        const stop = () => end(null);
        const timer = setTimeout(stop, LONGEST_MS);
        signal?.addEventListener('abort', stop);
        const hear = (from: (typeof early)[number]) => {
            const { pipe } = open;
            if (!pipe) return void early.push(from);
            if (over) return;
            if (!('line' in from)) return 'ended' in from ? stop() : undefined;
            for (const meant of dialect.hear(from.line)) {
                if ('text' in meant) said += meant.text;
                else if ('anew' in meant) said = '';
                else if ('done' in meant) end(meant.done ?? said);
                else if ('failed' in meant) stop();
                else if ('may' in meant) pipe.say(meant.answer(false));
            }
            dialect.later?.().forEach(pipe.say);
            if (!asked && dialect.thread?.()) {
                asked = true;
                dialect.ask(about, sound).forEach(pipe.say);
            }
        };
        openAssistant('codex', mind, TOLD, [], 'aside', hear).then((pipe) => {
            if (over) return void pipe.close();
            open.pipe = pipe;
            early.splice(0).forEach(hear);
            dialect.begin(TOLD, [], mind).forEach(pipe.say);
        }, stop);
    });
}
