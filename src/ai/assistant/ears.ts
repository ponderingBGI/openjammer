/**
 * Who hears what a tool of ours gives as sound: the model itself where it has
 * ears, and else the ears of another. Codex or Antigravity of the person then
 * listens for it, with a model that does, and it is told in words. Nothing of
 * that is kept, and who listens can do nothing but answer.
 */

import type { ToolAnswer } from '../ask/runTool';
import type { AskTool } from '../ask/toolbox';
import { DIALECTS } from './dialects';
import { jobDone, lastReport, takeOn, type Job, type Leg } from './job';
import { useModels, type Model } from './models';
import { lookForAssistants, openAssistant, type Begin, type Program } from './shell';

/** Who can listen for another, the first of them that is there, and the model to do it where the program does not say which of its own can. */
const EARS: ReadonlyArray<readonly [who: 'codex' | 'agy', fits: (model: Model) => boolean, otherwise: string]> = [
    ['codex', ({ hears }) => hears === true, 'gpt-6.3-astra'],
    ['agy', ({ id }) => id.startsWith('gemini-') && id.includes('neon') && !id.includes('orchestrator'), 'gemini-4-neon'],
];
const LONGEST_MS = 75_000;
/** One that mends listens again and again: it takes the time a producer needs. */
const MEND_MS = 40 * 60_000;

/** What stands before a sound it asked for. */
export const HEARD = 'This is what `listen` heard. Go on with what you are at.';

/** What one that puts the sound right needs. */
export interface Mending {
    /** What it is to do. */
    asked: string;
    /** How Openjammer works, and how things are. */
    system: string;
    patch: string;
    tools: readonly AskTool[];
    run: (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>;
}

const TOLD = `You are the ears of a music producer's assistant, which cannot hear and works by what you tell it. You are given a sound from the song it works on, with what is known of it: where the bars and sections are in it, what plays, what was measured. Say what you hear and what to do about it, as an experienced producer would to a colleague. If something is asked, answer that first and in full.

- What it sounds like: the harmony and the feel, how each instrument sounds (its tone, its attack, how long it rings, real or cheap), how they sit together (levels, low end, what covers what), how it moves from part to part, where it drags or repeats itself.
- What is wrong: a wrong note, a clash, a click, a hole, a harsh or dull tone, a part that comes in too hard or breaks off.
- Then the one to three changes that would help most.

Give each place by its bar, counted from the seconds you were given. Where you hear instruments one after the other, say a sentence on each by its name. Say what you are not sure of: exact pitches and counts are easily misheard, and it has the notes in writing. If it is silent or broken, say only that. Plain sentences, at most 220 words.`;

/** What one that mends is told on top of how Openjammer works. */
const MENDS = `

You can hear, and the assistant that asks you cannot. So this is yours: you are the producer. It told you what the music is about and what must stay; everything else you decide by ear and do yourself, with nobody to confirm it: the sound and the mix, which instruments play, the notes, new parts and melodies, what is left out, how a section builds, the form. Add tracks, effects and plugins where they help.

- You were given the sound of it as it is. \`listen\` gives you more: \`each\` for the instruments by themselves, \`only\` for a few together, and the same part again after you changed it.
- Work in rounds: hear what matters most, change it boldly, listen again, keep what is better and take back what is not. Big things first, and a mix does not save a dull song: is there a melody one hums, a groove, something that happens every eight bars, a section unlike the others, a length that lets it breathe? Write what is missing before you turn a knob. Then sounds; then the mix. Go on until you would put your name to it.
- Compare at the same loudness: louder is not better, and the person's volume stays as it is.
- The person may be listening to the song as you work. Never leave it broken between two edits.
- Leave the canvas tidy: names that say what a thing is, and groups for what belongs together.

When you are done, tell the assistant in at most 200 words what you changed, how it sounds now, and what is still weak. What stands in your instructions about one short sentence does not hold here.`;

interface Asked {
    told: string;
    /** What it is asked, by whether it goes on in a conversation that knows. */
    words: string | ((knows: boolean) => string);
    sound: string;
    level: string;
    begin?: Begin;
    longestMs: number;
    /** What it can do besides answering. */
    tools?: readonly AskTool[];
    run?: (name: string, args: Record<string, unknown>) => Promise<ToolAnswer>;
    /** What it says before it is done. */
    onSaid?: (words: string) => void;
    onOpen?: Leg['open'];
}

/** What `who` answers; null where it says nothing. */
async function askOne(who: Program, model: string, { told, words, sound, level, longestMs, tools = [], run, begin = 'aside', onSaid, onOpen }: Asked, signal?: AbortSignal): Promise<string | null> {
    const mind = { model, level };
    const dialect = DIALECTS[who]();
    return new Promise((resolve) => {
        let said = '';
        let over = false;
        let asked = false;
        const open: { pipe?: Awaited<ReturnType<typeof openAssistant>> } = {};
        const early: Parameters<Parameters<typeof openAssistant>[5]>[0][] = [];
        const end = (last: string | null) => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            signal?.removeEventListener('abort', stop);
            void open.pipe?.close();
            resolve(last?.trim() || null);
        };
        const stop = () => end(null);
        const timer = setTimeout(stop, longestMs);
        signal?.addEventListener('abort', stop);
        const uses = async (name: string, args: Record<string, unknown> | null, answer: (ok: boolean, text: string) => void) => {
            const did = args && run ? await run(name, args) : { ok: false, text: 'The arguments are not whole JSON. Send the call again.' };
            if (over) return;
            const heard = await heardBy(dialect.ears?.told, did, signal);
            answer(did.ok, heard.text);
            if (heard.sound) dialect.ears?.give(HEARD, heard.sound).forEach((line) => open.pipe?.say(line));
        };
        const hear = (from: (typeof early)[number]) => {
            const { pipe } = open;
            if (!pipe) return void early.push(from);
            if (over) return;
            if ('ended' in from) return stop();
            if ('call' in from) return void uses(from.name, from.args, (ok, text) => pipe.answer(from.call, ok, text));
            for (const meant of dialect.hear(from.line)) {
                if ('text' in meant) said += meant.text;
                else if ('anew' in meant) {
                    if (said.trim()) onSaid?.(said.trim());
                    said = '';
                }
                else if ('done' in meant) end(meant.done ?? said);
                else if ('failed' in meant) stop();
                else if ('tool' in meant) void uses(meant.tool, meant.args, (ok, text) => pipe.say(meant.answer(ok, text)));
                else if ('may' in meant) pipe.say(meant.answer(false));
            }
            dialect.later?.().forEach(pipe.say);
            // Codex takes a question once it has a thread; Antigravity keeps it until it can.
            if (!asked && (!dialect.thread || dialect.thread())) {
                asked = true;
                dialect.ask(typeof words === 'string' ? words : words(pipe.on), sound).forEach(pipe.say);
                onOpen?.((more, heard) => !over && dialect.ears?.give(more, heard).forEach(pipe.say));
            }
        };
        openAssistant(who, mind, told, tools, begin, hear).then((pipe) => {
            if (over) return void pipe.close();
            open.pipe = pipe;
            early.splice(0).forEach(hear);
            dialect.begin(told, tools, mind).forEach(pipe.say);
        }, stop);
    });
}

/** The first of the person's assistants that hears and answers; null where there is none. */
async function askEars(asked: Asked, signal?: AbortSignal): Promise<string | null> {
    const { here } = await lookForAssistants();
    let acted = false;
    const { run } = asked;
    const mine: Asked = run ? { ...asked, run: (name, args) => ((acted = true), run(name, args)) } : asked;
    for (const [who, fits, otherwise] of EARS) {
        if (signal?.aborted || !here.includes(who)) continue;
        const words = await askOne(who, useModels.getState().of[who]?.find(fits)?.id ?? otherwise, mine, signal);
        // Another does not take over what one is in the middle of: that one goes on itself.
        if (words || acted) return words;
    }
    return null;
}

/** What somebody with ears says of `sound`. */
const borrowEars = (sound: string, about: string, signal?: AbortSignal) => askEars({ told: TOLD, words: about, sound, level: 'low', longestMs: LONGEST_MS }, signal);

/** Have somebody with ears put the sound right, and say what they did. `kept`: what they were at before Openjammer was started again. */
export async function borrowHands({ url, about, mend, kept }: NonNullable<ToolAnswer['sound']> & { mend: Mending; kept?: Job }, signal?: AbortSignal): Promise<string | null> {
    const { here } = await lookForAssistants();
    if (!EARS.some(([who]) => here.includes(who))) return null;
    return takeOn('The producer', { asked: mend.asked, sound: url, run: mend.run, ...(kept ? { kept } : {}) }, ({ on, words, run, said, open, signal: stopped }) =>
        askEars({
            told: mend.system + MENDS,
            words: (knows) => (knows ? `${words(true)}\n\n${about}` : `<patch>\n${mend.patch}\n</patch>\n\nWhat you hear is this:\n${about}\n\n${words(false)}`),
            sound: url,
            level: 'high',
            begin: on ? 'job-on' : 'job',
            longestMs: MEND_MS,
            tools: mend.tools,
            run,
            onSaid: said,
            onOpen: open,
        }, stopped), signal);
}

const workedOn = (did: string | null) => (did ? `Somebody with ears worked on it and says:\n${did}\n\nThe patch has changed: \`look\` before you go on.` : 'Nobody here with ears could take this on, or they did not finish: `look` at the patch, for some of it may be changed.');

/** What came of the work that was handed on: waits for one that is at it. */
export async function reportOfWork(): Promise<string> {
    const done = await jobDone();
    if (done) return workedOn(done.words);
    const last = lastReport();
    return last ? workedOn(last) : 'Nobody is at work on the song.';
}

/** An answer with what was heard in it: as sound for one with ears, who is told so by `ears`, and for another in words. */
export async function heardBy(ears: string | undefined, { text, sound }: Pick<ToolAnswer, 'text' | 'sound'>, signal?: AbortSignal): Promise<{ text: string; sound?: string }> {
    if (!sound) return { text };
    // First, for an agent that uses it in a script may print no more than the beginning.
    if (ears) return { text: `${ears}\n${text}${sound.mend ? '\nYou hear it, so mend it yourself: `mend` is for one that does not.' : ''}`, sound: sound.url };
    const { mend } = sound;
    if (mend) {
        return { text: workedOn(await borrowHands({ ...sound, mend }, signal)) };
    }
    const words = await borrowEars(sound.url, sound.about, signal);
    return { text: words ? `Somebody with ears listened to it for you, and says (of exact notes and counts it is a guess; the patch has them):\n${words}\n\nWhat is known of it:\n${text}` : `${text}\nNobody here can hear it for you: go by the numbers and the notes. With Codex or Antigravity on this computer, one of their models would.` };
}
