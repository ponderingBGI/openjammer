/**
 * Who hears what a tool of ours gives as sound: the model itself where it has
 * ears, and else the ears of another. Codex or Antigravity of the person then
 * listens for it, with a model that does, and it is told in words. Nothing of
 * that is kept, and who listens can do nothing but answer.
 */

import type { ToolAnswer } from '../ask/runTool';
import { DIALECTS } from './dialects';
import { useModels, type Model } from './models';
import { lookForAssistants, openAssistant, type Program } from './shell';

/** Who can listen for another, the first of them that is there, and the model to do it where the program does not say which of its own can. */
const EARS: ReadonlyArray<readonly [who: 'codex' | 'agy', fits: (model: Model) => boolean, otherwise: string]> = [
    ['codex', ({ hears }) => hears === true, 'gpt-6.3-astra'],
    ['agy', ({ id }) => id.startsWith('gemini-') && id.includes('neon') && !id.includes('orchestrator'), 'gemini-4-neon'],
];
const LONGEST_MS = 75_000;

const TOLD = `You are the ears of a music producer's assistant, which cannot hear and works by what you tell it. You are given a sound from the song it works on, with what is known of it: where the bars and sections are in it, what plays, what was measured. Say what you hear and what to do about it, as an experienced producer would to a colleague. If something is asked, answer that first and in full.

- What it sounds like: the harmony and the feel, how each instrument sounds (its tone, its attack, how long it rings, real or cheap), how they sit together (levels, low end, what covers what), how it moves from part to part, where it drags or repeats itself.
- What is wrong: a wrong note, a clash, a click, a hole, a harsh or dull tone, a part that comes in too hard or breaks off.
- Then the one to three changes that would help most.

Give each place by its bar, counted from the seconds you were given. Where you hear instruments one after the other, say a sentence on each by its name. Say what you are not sure of: exact pitches and counts are easily misheard, and it has the notes in writing. If it is silent or broken, say only that. Plain sentences, at most 220 words.`;

/** What `who` says of `sound`; null where it says nothing. */
async function listens(who: Program, model: string, sound: string, about: string, signal?: AbortSignal): Promise<string | null> {
    const mind = { model, level: 'low' };
    const dialect = DIALECTS[who]();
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
            // Codex takes a question once it has a thread; Antigravity keeps it until it can.
            if (!asked && (!dialect.thread || dialect.thread())) {
                asked = true;
                dialect.ask(about, sound).forEach(pipe.say);
            }
        };
        openAssistant(who, mind, TOLD, [], 'aside', hear).then((pipe) => {
            if (over) return void pipe.close();
            open.pipe = pipe;
            early.splice(0).forEach(hear);
            dialect.begin(TOLD, [], mind).forEach(pipe.say);
        }, stop);
    });
}

/** What somebody with ears says of `sound`; null where there is nobody to listen. */
export async function borrowEars(sound: string, about: string, signal?: AbortSignal): Promise<string | null> {
    const { here } = await lookForAssistants();
    for (const [who, fits, otherwise] of EARS) {
        if (signal?.aborted || !here.includes(who)) continue;
        const words = await listens(who, useModels.getState().of[who]?.find(fits)?.id ?? otherwise, sound, about, signal);
        if (words) return words;
    }
    return null;
}

/** An answer with what was heard in it: as sound for one with ears, who is told so by `ears`, and for another in words. */
export async function heardBy(ears: string | undefined, { text, sound }: Pick<ToolAnswer, 'text' | 'sound'>, signal?: AbortSignal): Promise<{ text: string; sound?: string }> {
    if (!sound) return { text };
    // First, for an agent that uses it in a script may print no more than the beginning.
    if (ears) return { text: `${ears}\n${text}`, sound: sound.url };
    const words = await borrowEars(sound.url, sound.about, signal);
    return { text: words ? `Somebody with ears listened to it for you, and says (of exact notes and counts it is a guess; the patch has them):\n${words}\n\nWhat is known of it:\n${text}` : `${text}\nNobody here can hear it for you: go by the numbers and the notes. With Codex or Antigravity on this computer, one of their models would.` };
}
