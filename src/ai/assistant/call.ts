/**
 * A voice call with the assistant: it hears the person all the while and
 * speaks into their headphones, and either may speak while the other does.
 *
 * Codex holds it, with the voice of ChatGPT. Two take part there: the voice,
 * which talks and hears and can do nothing, and the thread behind it, which it
 * hands on what is to be done and which has the tools. The sound goes over a
 * line of its own (`src-tauri/src/assistant/call.rs`).
 */

import type { Account } from '../ask/account';
import type { AskTool } from '../ask/toolbox';
import type { ToolAnswer } from '../ask/runTool';
import { TalkError } from '../ask/talk';
import { atRate, EAR_RATE, hears, small } from '../voice/ear';
import { ask } from './allow';
import { wayOf, whyNot } from './conversation';
import type { Meant } from './dialects';
import { HEARD, heardBy } from './ears';
import { NAMES } from './programs';
import { answerLine, closeLine, lineHears, lookForAssistants, openLine, useReach } from './shell';
import { take, type Way } from './standing';

/** Something they asked for in the call, while it is done. */
export interface Turn {
    /** They said more before it was done. */
    more: (words: string) => void;
    run: (name: string, args: unknown) => Promise<ToolAnswer>;
    text: (text: string) => void;
    done: (text: string) => void;
    failed: (why: string) => void;
    /** The call ended before it was done. */
    left: () => void;
}

export interface CallWork {
    account: Account;
    system: string;
    tools: readonly AskTool[];
    /** How things are as it begins: the canvas, what it knows of them, and what was said outside of the conversation called `name`. */
    now: (name: string) => string;
    /** What the patch runs at. */
    rate: number;
    onUp: () => void;
    onVoice: (sound: string) => void;
    /** What they say, or what it says, as far as it is known: it grows as they speak. */
    onWords: (who: 'they' | 'it', words: string) => void;
    onTurn: (words: string) => Turn;
    /** It is over, and nobody here ended it. */
    onEnd: (why: string) => void;
}

export interface Call {
    hear: (sound: Float32Array, rate: number) => void;
    stop: () => void;
}

/** What the voice is told, which sees nothing of the canvas. */
const VOICE = `You are the assistant inside Openjammer, a program for live music and visuals. You talk with a musician through their headphones while they play, maybe on a stage. Nobody else hears you.

- Whatever they want done, changed, played, stopped, found or looked up, and every question about their song, canvas or devices, you hand on at once, with all they said about it. You see none of it yourself. Something new they say while the last thing is still being done is handed on as well, and so is a correction.
- Speak as little as possible: they are playing. While something is being done say nothing, or one or two words. When it is done, one short sentence of what is there now. Never say that something is done before you were told so.
- You hear them all the time. Singing, playing, counting in, or talk with others is not for you: stay silent, and do nothing about it.
- When they interrupt you, stop, and do what they say.
- Talk as a bandmate does, in their language. Read out no names of nodes, ports or files, and no numbers they did not ask for.`;

/** What the thread behind it is told: it is the one that is asked by words too. */
const IN_CALL = `You are in a voice call with them. What they want is handed on to you by the voice that talks with them, and your last words are said to them aloud in their headphones: one short sentence, as it is spoken, with no ids and no marks. Act at once; say nothing before you do. You hear how things are when the call begins. You and they change it as you go, so \`look\` where it matters and you did not make it yourself.`;

const BEGINS = `${IN_CALL}\n\nThis is how things are now.\n\n`;

/** Codex takes up no call that begins with more than 8192 tokens, which it counts as four bytes each. */
const TAKES = 8192 * 4;
/** So many bytes of how things are fit in, with room for how Codex may count another day. */
export const CALL_ROOM = Math.floor(TAKES * 0.9) - new TextEncoder().encode(BEGINS).length;

/** Whether this assistant holds calls: only Codex does, and only where it may use the computer, since it refuses one in a thread that is closed off. */
export async function holdsCalls({ service }: Account): Promise<boolean> {
    if (service !== 'codex') return false;
    await lookForAssistants();
    return !!useReach.getState().folder;
}

/** Codex as a call wants it, or why it holds none. */
async function wayToCall(account: Account, system: string, tools: readonly AskTool[]): Promise<Way> {
    if (account.service !== 'codex') throw new TalkError('For a call your assistant runs on Codex. Choose it under Assistant in the settings.');
    await lookForAssistants();
    if (!useReach.getState().folder) throw new TalkError('Codex holds a call only when it may use your computer. You choose that under Assistant in the settings.');
    return wayOf(account, system, tools);
}

/** Begin one. Rejects with a {@link TalkError} that says why there is none. */
export async function holdCall(work: CallWork): Promise<Call> {
    const { account, system, tools } = work;
    const standing = await take(await wayToCall(account, system, tools), { call: true }).catch((error: unknown) => {
        throw error instanceof TalkError ? error : whyNot('codex', error instanceof Error ? error.message : String(error));
    });
    const { pipe } = standing;
    const begins = work.now(standing.name);

    const ears = hears(account) ? standing.dialect.ears : undefined;
    const over = new AbortController();
    let turn: Turn | undefined;
    /** What was handed on before its turn began. */
    let words = '';
    let said = '';
    /** What each of the two is saying now. */
    const saying = { they: '', it: '' };
    /** Whether the call was taken up, and whether it was turned down before it was. */
    let answered = false;
    let refused = false;

    const stop = () => {
        if (over.signal.aborted) return;
        over.abort();
        turn?.left();
        closeLine();
        // It starts again where this one ends, and stands by for what comes next.
        standing.back(refused);
    };
    const end = (why: string) => {
        if (over.signal.aborted) return;
        stop();
        work.onEnd(whyNot('codex', why).message);
    };
    const now = (): Turn => {
        turn ??= work.onTurn(words);
        words = '';
        return turn;
    };

    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- another program's, read word by word
    function follow({ method, params, error }: Record<string, any>, all: readonly Meant[]): void {
        if (method === undefined) return error && end(String(error.message ?? ''));
        switch (method) {
            case 'thread/realtime/sdp':
                answered = true;
                return void answerLine(String(params.sdp)).catch((failed: unknown) => end(String(failed)));
            case 'thread/realtime/error':
                // Nothing of it began: the program is as it was, and need not start again.
                refused = !answered;
                return end(String(params.message));
            case 'thread/realtime/closed':
                return end(String(params.reason ?? 'The call ended.'));
            case 'thread/realtime/itemAdded': {
                if (params.item?.type !== 'handoff_request') return undefined;
                const asked = String(params.item.input_transcript ?? '').trim();
                if (turn) turn.more(asked);
                else words = asked;
                return undefined;
            }
            case 'thread/realtime/transcript/delta':
            case 'thread/realtime/transcript/done': {
                const who = params.role === 'user' ? 'they' : 'it';
                const whole = typeof params.text === 'string';
                const now = whole ? String(params.text) : saying[who] + String(params.delta ?? '');
                saying[who] = whole ? '' : now;
                const read = now.replace(/\s+([,.?!])/g, '$1').replace(/\s+/g, ' ').trim();
                return read ? work.onWords(who, read) : undefined;
            }
            case 'turn/started':
                now();
                said = '';
                return undefined;
        }
        for (const meant of all) {
            if ('text' in meant) now().text((said += meant.text));
            else if ('anew' in meant) said = '';
            else if ('tool' in meant) {
                const { tool, args, answer } = meant;
                const did: Promise<ToolAnswer> = args ? now().run(tool, args) : Promise.resolve({ ok: false, text: 'The arguments are not whole JSON. Send the call again.' });
                void did.then(async (it) => {
                    const { text, sound } = await heardBy(ears?.told, it, over.signal);
                    pipe.say(answer(it.ok, text));
                    if (sound && !over.signal.aborted) ears?.give(HEARD, sound).forEach(pipe.say);
                });
            } else if ('may' in meant) void (meant.may ? ask(NAMES.codex, meant.may, over.signal) : Promise.resolve(false)).then((yes) => pipe.say(meant.answer(yes)));
            else {
                if ('failed' in meant) now().failed(whyNot('codex', meant.failed).message);
                else now().done(said);
                turn = undefined;
            }
        }
    }

    standing.hear((from) => {
        if (over.signal.aborted) return;
        if ('ended' in from) end(from.ended || 'Codex ended.');
        else if ('line' in from) follow(from.line, from.meant);
    });
    const sdp = await openLine(work.rate, (from) => {
        if ('up' in from) work.onUp();
        else if ('sound' in from) work.onVoice(from.sound);
        else end(from.ended || 'The call ended.');
    }).catch((error: unknown) => {
        stop();
        throw new TalkError(String(error));
    });
    pipe.say({ id: 'call', method: 'thread/realtime/start', params: { threadId: standing.dialect.thread!(), prompt: VOICE, realtimeStartInstructions: `${BEGINS}${begins}`, transport: { type: 'webrtc', sdp } } });
    return {
        hear: (sound, rate) => {
            if (!over.signal.aborted) void lineHears(small(atRate(sound, rate, EAR_RATE))).catch(() => {});
        },
        stop,
    };
}
