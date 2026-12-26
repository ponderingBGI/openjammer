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
import { TalkError } from '../ask/talk';
import { atRate, EAR_RATE, small } from '../voice/ear';
import { ask } from './allow';
import { mindOf, outside, whyNot } from './conversation';
import { DIALECTS } from './dialects';
import { NAMES } from './programs';
import { answerLine, closeLine, lineHears, lookForAssistants, openAssistant, openLine, useReach, type FromAssistant, type Mind, type Pipe } from './shell';

/** Something they asked for in the call, while it is done. */
export interface Turn {
    /** They said more before it was done. */
    more: (words: string) => void;
    run: (name: string, args: unknown) => Promise<{ ok: boolean; text: string }>;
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
    /** How things are as it begins: the canvas, and what it knows of them. */
    now: string;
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

const IN_CALL = `

You are in a voice call with them. What they want is handed on to you by the voice that talks with them, and your last words are said to them aloud in their headphones: one short sentence, as it is spoken, with no ids and no marks. Act at once; say nothing before you do. You hear how things are when the call begins. You and they change it as you go, so \`look\` where it matters and you did not make it yourself.`;

/** Codex with a thread to call in, before anybody calls. */
interface Standing {
    pipe: Pipe;
    thread: string;
    hear: (to: (from: FromAssistant) => void) => void;
}

/** What Codex writes, once somebody listens. */
function heardLater() {
    let listener: ((from: FromAssistant) => void) | undefined;
    const before: FromAssistant[] = [];
    return {
        from: (from: FromAssistant) => (listener ? listener(from) : void before.push(from)),
        hear: (to: (from: FromAssistant) => void) => {
            listener = to;
            before.splice(0).forEach(to);
        },
    };
}

async function stand(mind: Mind, instructions: string, tools: readonly AskTool[]): Promise<Standing> {
    const { from, hear } = heardLater();
    const pipe = await openAssistant('codex', mind, instructions, tools, from);
    const thread = await new Promise<string>((resolve, reject) => {
        hear((said) => {
            if ('ended' in said) reject(new Error(said.ended));
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- another program's, read word by word
            const { method, result, error } = ('line' in said ? said.line : {}) as Record<string, any>;
            if (method !== undefined) return;
            if (error) reject(new Error(String(error.message ?? '')));
            else if (result?.thread?.id) resolve(String(result.thread.id));
        });
        DIALECTS.codex().begin(instructions, tools, mind).forEach(pipe.say);
    }).catch((error: unknown) => {
        pipe.close();
        throw error;
    });
    const after = heardLater();
    hear(after.from);
    return { pipe, thread, hear: after.hear };
}

let spare: { key: string; standing: Promise<Standing> } | undefined;

export function letCallGo(): void {
    void spare?.standing.then(({ pipe }) => pipe.close(), () => {});
    spare = undefined;
}

/** Whether this assistant holds calls: only Codex does, and only where it may use the computer, since it refuses one in a thread that is closed off. */
export async function holdsCalls({ service }: Account): Promise<boolean> {
    if (service !== 'codex') return false;
    await lookForAssistants();
    return !!useReach.getState().folder;
}

/** Codex as a call wants it, or why it holds none. */
async function ways(account: Account, system: string, tools: readonly AskTool[]) {
    if (account.service !== 'codex') throw new TalkError('For a call your assistant runs on Codex. Choose it under Assistant in the settings.');
    await lookForAssistants();
    const { folder, unasked } = useReach.getState();
    if (!folder) throw new TalkError('Codex holds a call only when it may use your computer. You choose that under Assistant in the settings.');
    const instructions = system + outside(folder) + IN_CALL;
    const mind = mindOf(account);
    return { key: JSON.stringify([mind, folder, unasked, instructions, tools.map(({ name }) => name)]), fresh: () => stand(mind, instructions, tools) };
}

/** Have one stand by: it takes some seconds to start, and a call is wanted now. Nothing is asked of a model before somebody calls. */
export async function readyCall(account: Account, system: string, tools: readonly AskTool[]): Promise<void> {
    const way = await ways(account, system, tools).catch(() => null);
    if (way && spare?.key === way.key) return;
    letCallGo();
    if (!way) return;
    const standing = way.fresh();
    spare = { key: way.key, standing };
    standing.then(
        ({ hear }) => hear((from) => {
            // It ended while it stood by.
            if ('ended' in from && spare?.standing === standing) spare = undefined;
        }),
        () => spare?.standing === standing && (spare = undefined),
    );
}

/** Begin one. Rejects with a {@link TalkError} that says why there is none. */
export async function holdCall(work: CallWork): Promise<Call> {
    const { account, system, tools } = work;
    const { key, fresh } = await ways(account, system, tools);
    const ready = spare?.key === key ? spare.standing : undefined;
    if (ready) spare = undefined;
    const { pipe, thread, hear } = await (ready?.catch(fresh) ?? fresh()).catch((error: unknown) => {
        throw whyNot('codex', error instanceof Error ? error.message : String(error));
    });

    const dialect = DIALECTS.codex();
    const over = new AbortController();
    let turn: Turn | undefined;
    /** What was handed on before its turn began. */
    let words = '';
    let said = '';
    /** What each of the two is saying now. */
    const saying = { they: '', it: '' };

    const stop = () => {
        if (over.signal.aborted) return;
        over.abort();
        turn?.left();
        closeLine();
        pipe.close();
        // The next one is wanted as soon.
        void readyCall(account, system, tools);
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
    function follow({ id, method, params, result, error }: Record<string, any>): void {
        if (method === undefined) return error && end(String(error.message ?? ''));
        switch (method) {
            case 'thread/realtime/sdp':
                return void answerLine(String(params.sdp)).catch((failed: unknown) => end(String(failed)));
            case 'thread/realtime/error':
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
        for (const meant of dialect.hear({ id, method, params, result })) {
            if ('text' in meant) now().text((said += meant.text));
            else if ('anew' in meant) said = '';
            else if ('tool' in meant) {
                const { tool, args, answer } = meant;
                void (args ? now().run(tool, args) : Promise.resolve({ ok: false, text: 'The arguments are not whole JSON. Send the call again.' })).then(({ ok, text }) => pipe.say(answer(ok, text)));
            } else if ('may' in meant) void (meant.may ? ask(NAMES.codex, meant.may, over.signal) : Promise.resolve(false)).then((yes) => pipe.say(meant.answer(yes)));
            else {
                if ('failed' in meant) now().failed(whyNot('codex', meant.failed).message);
                else now().done(said);
                turn = undefined;
            }
        }
    }

    hear((from) => {
        if (over.signal.aborted) return;
        if ('ended' in from) end(from.ended || 'Codex ended.');
        else if ('line' in from) follow(from.line);
    });
    const sdp = await openLine(work.rate, (from) => {
        if ('up' in from) work.onUp();
        else if ('sound' in from) work.onVoice(from.sound);
        else end(from.ended || 'The call ended.');
    }).catch((error: unknown) => {
        stop();
        throw new TalkError(String(error));
    });
    pipe.say({ id: 'call', method: 'thread/realtime/start', params: { threadId: thread, prompt: VOICE, realtimeStartInstructions: `This is how things are now.\n\n${work.now}`, transport: { type: 'webrtc', sdp } } });
    return {
        hear: (sound, rate) => {
            if (!over.signal.aborted) void lineHears(small(atRate(sound, rate, EAR_RATE))).catch(() => {});
        },
        stop,
    };
}
