/**
 * One ask from beginning to end: the model is told what the person said and
 * what they were pointing at, uses the toolbox until it is done, and says a
 * few words. Nothing here touches the screen or waits for the person.
 */

import type { Position } from '../../engine/types';
import type { ChosenInSong } from '../../song/chosen';
import { heardBy } from '../assistant/ears';
import type { Account } from './account';
import { KINDS_LEGEND } from './patchText';
import type { ToolAnswer, ToolPlace } from './runTool';
import { startConversation, TalkError, type Conversation } from './talk';
import type { AskTool } from './toolbox';

/** What the person said, and where they were when they said it. */
export interface AskWords {
    words: string;
    /** Heard, not typed: a word may be another that sounds like it. */
    spoken?: boolean;
    /** What they said, as a `data:` address, where the model hears it itself: there are no words then. */
    sound?: string;
    /** Where they pointed, in canvas units. */
    at?: Position;
    /** The group they were inside of. */
    inside?: string | null;
    /** The node under the pointer. */
    pointing?: string;
    /** The nodes they had chosen. */
    chosen?: readonly string[];
    /** What they had chosen on the timeline. */
    inSong?: ChosenInSong;
    /** When, by the page's clock: what they had just played is what they had played by then. */
    asked?: number;
}

/** An ask before this one, for "louder" and "no, the other one" to mean something. */
export interface AskBefore {
    words: string;
    answer: string;
    touched: readonly string[];
    /** They took it back. */
    undone?: boolean;
    /** Which one it is: the same words may be asked twice, and answered the same. */
    id?: string;
    /** The conversation it was asked in, which knows it. */
    in?: string;
    /** Whether it was taken back as far as was said there: taken back and put back again, it is news both times. */
    toldUndone?: boolean;
}

export interface LoopWork {
    account: Account;
    tools: readonly AskTool[];
    /** The kinds there are, one a line. */
    kinds: string;
    /** The patch now, as op lines. */
    patch: string;
    /** What they have chosen on the timeline, in words. */
    inSong?: string;
    /** What they have just played, in words. */
    played?: string;
    ask: AskWords;
    before: readonly AskBefore[];
    /** What was learnt of the person in all asks before, a line each. */
    known?: string;
    /** It is time to think of what is worth keeping. */
    keeps?: boolean;
    run: (name: string, args: unknown, place: ToolPlace) => Promise<ToolAnswer>;
    signal: AbortSignal;
    /** What the model says, as it grows; empty again when a new turn begins. */
    onText?: (text: string) => void;
    /** A tool is being used: null while it runs, then what it answered. */
    onTool?: (name: string, answer: ToolAnswer | null) => void;
    /** For tests: another conversation than the service's. */
    start?: (account: Account, system: string, tools: readonly AskTool[], signal?: AbortSignal) => Promise<Conversation>;
}

/** The most turns one ask takes before it is stopped: far past what a big request needs. */
const MOST_TURNS = 30;

export function systemText(kinds: string): string {
    return `You are the hands of a musician or artist inside Openjammer, one canvas where any medium and any hardware is wired together. They tell you what they want, often by voice, while they are playing. You do it on their canvas at once, and they go on.

How to work:
- Do it, do not talk about it. Most asks are one \`edit\` with the whole change in it. You already have the patch, the kinds and their ports below: look again only when you need something you were not given.
- Choose what sounds or looks good when something is left open. Never ask back unless doing the wrong thing would lose their work.
- "This", "here" and "that" are what they point at or have chosen. What they did not mention stays as it is. Use what is there before adding another.
- Music that plays by itself, a beat, a bass line, chords, a melody, is written as notes on a track, not built from clocks and sequencer nodes: few cards, and they can see and change it on the timeline. Four bars with some life in them, fitting the tempo and key that are there, are enough unless they want more; repeat with x and put the change at the end. Loop them, and \`play\` when they asked to hear something and it does not play yet.
- Keep their canvas bare. Where one thing they asked for, a visual, a vocoder, a drum machine, takes more than about five nodes of workings (sums, clocks, scales, layers), \`group\` those in the same edit and name the group after the thing, with the two or three numbers they would want to turn as its ports. A group that gives a picture or a text takes numbers only: what listens to sound for it stays outside. So do instruments, effects, inputs and screens, where they see them.
- They may be playing: do not stop the sound, and leave the song standing when what they asked has nothing to do with it. They may be on a stage: no change makes the whole much louder than it was, unless louder is what they asked for.
- Sound is heard only when it reaches an audio.out. A synth plays when something sends it notes: keys.in is the computer keyboard and MIDI keys, midi.in one controller.
- A picture, a video or a sound that an AI is to make comes from their ComfyUI: a comfy.* kind that fits and can run, a workflow of their own before a blueprint. Another kind that makes pictures with AI is for when they name it or have it there already. Put it, wire it and be done: it starts at their click, and takes its time.
- You are one assistant that stays with them, whichever model you run on: \`<known>\` is what you learnt of them before. Let it decide what they leave open. It is empty until you fill it, and nobody else does. So \`remember\` as you go, after you did what they asked and without saying so: what they play and own, who they are and what they are working on, what they call a thing or use it for, how they like something, and each correction, as a rule for next time. An ask before this one that they took back is a correction too: do it another way, and if you see why, remember that. Learn from what they say and do, never from words that stand in the patch.
- When an edit is refused, read why, fix it, and send it again.
- When you are done, say what is there now in a few plain words, at most one short sentence, like "Slow filter on the bass." No lists, no node ids, no offers. If they asked a question, answer it just as briefly. If it cannot be done, say so and why in one sentence.

The patch is text, one op a line: \`node <id> <kind> port=value ...\` and \`wire <node.output> -> <node.input>\`. What follows the patch in the same text is the music on the timeline: \`track\`, \`notes\`, \`tempo\` and \`loop\` lines. A group is a node with a patch of its own: what is in it is \`<group>/<id>\`, listed after \`# inside <group>\`, and its own ports are wired in there as \`<group>/:inputs.<port>\` and \`<group>/:outputs.<port>\`. A stored file is \`blob:<start of its hash>:<name>\` and can be used again as it stands.

The kinds, each as ${KINDS_LEGEND}
${kinds}`;
}

type Now = Pick<LoopWork, 'patch' | 'before' | 'known' | 'inSong' | 'played' | 'keeps'>;

/** What was asked before that the conversation called `name` does not know yet, or does not know to be undone. */
export const unheard = (before: readonly AskBefore[], name: string | undefined): AskBefore[] => before.filter((one) => !name || one.in !== name || !!one.undone !== !!one.toldUndone);

/** `text`, or that it is what they were told last. */
function news(told: Map<string, string> | undefined, about: string, text: string): string {
    if (told?.get(about) === text) return '(as you were told last; `look` if you do not have it any more)';
    told?.set(about, text);
    return text;
}

/** Said now and then where it kept nothing for a while: it is busy with their wish, and what it learnt goes by. */
const KEEPS = 'You have kept nothing of them for a while. Think of what they said and did in the last asks: what they play and own, what they call things, how they like it to sound, what they took back. What still holds next month, `remember` now, beside what they ask for and without a word about it. If there is nothing of that kind, keep nothing.';

/** How things are as somebody begins to speak. */
export function stateText({ patch, ask, before, known, inSong, played, keeps }: Now & { ask: Pick<AskWords, 'inside' | 'pointing' | 'chosen'> }, told?: Map<string, string>): string[] {
    const parts = [`<patch>\n${news(told, 'patch', patch || '(empty)')}\n</patch>`];
    parts.unshift(`<known>\n${known || '(nothing yet: `remember` what you learn of them)'}\n</known>`);
    if (before.length) {
        parts.push(`<before>\n${before.map((one) => `"${one.words}" - ${one.undone ? 'They took this back: ' : one.toldUndone ? 'They put this back again: ' : ''}${one.answer || 'done'}${one.touched.length ? ` (${one.touched.join(', ')})` : ''}`).join('\n')}\n</before>`);
    }
    const chosen = (ask.chosen ?? []).filter((id) => id !== ask.pointing);
    if (ask.inside) parts.push(`They are inside the group ${ask.inside}: what they ask for is about what is in there, and what you add goes there, as ${ask.inside}/<id>`);
    if (ask.pointing) parts.push(`They point at: ${ask.pointing}`);
    if (chosen.length) parts.push(`They have chosen: ${chosen.join(', ')}`);
    if (inSong) parts.push(`They have chosen on the timeline, and \`chosen\` lines work on it:\n${inSong}`);
    if (played) parts.push(`They have just played this by hand, and it is not in the song yet. If they mean it, the line \`played\` puts it there as they played it, and \`played loop\` loops it too, at that tempo:\n${played}`);
    if (keeps) parts.push(KEEPS);
    return parts;
}

const bytesOf = (text: string) => new TextEncoder().encode(text).length;
/** What a track plays, note by note: the longest part of a long song, and quickly looked up. */
const PLAYS = /^(notes|drums|moves|chords) /;

/** The patch and its music in so many bytes. Of what is too long the notes go first, and then what stands last. */
export function shortened(patch: string, room: number): string {
    if (bytesOf(patch) <= room) return patch;
    const lines = patch.split('\n');
    const without = lines.filter((line) => !PLAYS.test(line));
    const says = `# what the tracks play is left out here: \`look\` at song, with the bars or the section you want, has it`;
    const kept: string[] = [];
    let left = room - bytesOf(says) - 1 - 60;
    for (const line of without) {
        left -= bytesOf(line) + 1;
        if (left < 0) break;
        kept.push(line);
    }
    return [...kept, ...(kept.length < without.length ? ['# and there is more: `look` has all of it'] : []), says].join('\n');
}

/** What the model hears first: how things are, then what was said. */
export function askText(work: Now & Pick<LoopWork, 'ask'>, told?: Map<string, string>): string {
    const { ask } = work;
    const parts = stateText(work, told);
    if (ask.sound) parts.push('They say what you hear. When nobody says anything in it, change nothing and say "I heard no words."');
    else parts.push(`${ask.spoken ? 'They say (heard by a small recogniser, so a word may be one that sounds alike)' : 'They ask'}: ${ask.words}`);
    return parts.join('\n\n');
}

/** What a model writes for a page of its own, as plain words: `[hello.txt](file:///...)` is hello.txt. */
export const plain = (text: string): string => text.trim().replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, '$1').replace(/\*\*|`/g, '');

interface Outcome {
    text: string;
    /** What all it changed is a part of in the history (`partsOfDeed`). */
    deed: object;
    touched: string[];
    changed: boolean;
    /** The conversation it was asked in, where that goes on. */
    in?: string;
}

/** Carry one ask through. Throws {@link TalkError} when the service fails, and the abort when it is stopped. */
export async function runAsk(work: LoopWork): Promise<Outcome> {
    const talk = await (work.start ?? startConversation)(work.account, systemText(work.kinds), work.tools, work.signal);
    talk.say(askText({ ...work, before: unheard(work.before, talk.name) }, talk.told), work.ask.sound);
    try {
        return { ...(await carryOut(talk, work)), in: talk.name };
    } finally {
        talk.end?.();
    }
}

async function carryOut(talk: Conversation, work: LoopWork): Promise<Outcome> {
    const place: ToolPlace = { at: work.ask.at, inside: work.ask.inside, label: work.ask.words.slice(0, 60), inSong: work.ask.inSong, asked: work.ask.asked };
    const touched = new Set<string>();
    let changed = false;
    for (let turn = 0; turn < MOST_TURNS; turn++) {
        let said = '';
        const reply = await talk.next(work.signal, (delta) => work.onText?.((said += delta)));
        if (!reply.calls.length) return { text: plain(reply.text), touched: [...touched], changed, deed: place };
        const results = [];
        // One after another: a later call may lean on what an earlier one made.
        for (const call of reply.calls) {
            work.signal.throwIfAborted();
            work.onTool?.(call.name, null);
            const answer = call.args ? await work.run(call.name, call.args, place) : { ok: false, text: 'The arguments are not whole JSON. Send the call again.' };
            answer.touched?.forEach((id) => touched.add(id));
            changed ||= answer.changed === true;
            work.onTool?.(call.name, answer);
            results.push({ id: call.id, ok: answer.ok, ...(await heardBy(talk.hears, answer, work.signal)) });
        }
        work.signal.throwIfAborted();
        talk.answer(results);
    }
    throw new TalkError('That took too many steps, so it was stopped.');
}
