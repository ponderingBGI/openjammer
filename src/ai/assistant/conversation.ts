/**
 * An ask carried out by the person's own Claude Code, Codex, Pi or Antigravity. To the rest
 * of the page it is a conversation like one with a service (`ask/talk.ts`): it
 * says words and uses tools, and the page carries those out.
 *
 * It is one conversation that goes on from ask to ask (`standing.ts`).
 */

import { levelOf, useAccount, type Account } from '../ask/account';
import { TalkError, type Call, type Conversation, type Reply } from '../ask/talk';
import type { AskTool } from '../ask/toolbox';
import { hears } from '../voice/ear';
import { ask } from './allow';
import { NAMES, programOf, SIGN_IN } from './programs';
import { lookForAssistants, useReach, type Mind, type Program } from './shell';
import { letGo, ready, take, type Way } from './standing';

/** The tool Claude Code asks with before it acts (`serve.rs`). */
const ALLOW = 'allow';

export function whyNot(who: Program, said: string): TalkError {
    const name = NAMES[who];
    if (/log ?in|sign(ed)? ?in|unauthor|authenticat|api key|no models? (available|selected)/i.test(said)) return new TalkError(`${name} is not signed in. ${SIGN_IN[who]}`, true);
    if (/limit|quota/i.test(said)) return new TalkError(said.length < 160 ? said : `The limit of ${name} is reached.`);
    return new TalkError(said && said.length < 200 ? said : `${name} did not answer.`);
}

/** What each calls a tool of ours: some have one of their own by the same name. */
const CALLED: Partial<Record<Program, string>> = { claude: 'mcp__openjammer__', pi: 'openjammer_', agy: 'mcp_openjammer_' };
const called = (who: Program) => (CALLED[who] ? `\n\nThe tools of Openjammer are called ${CALLED[who]}edit, ${CALLED[who]}look and so on here.` : '');

/** Claude Code cuts what a tool says of itself off after 4096 characters. */
const CLAUDE_READS = 4_000;

/** The same tools for one that reads only so much of each: the rest of a long one goes to the instructions. */
export function short(who: Program, tools: readonly AskTool[]): { tools: readonly AskTool[]; besides: string } {
    if (who !== 'claude') return { tools, besides: '' };
    const long = tools.filter(({ description }) => description.length > CLAUDE_READS);
    return {
        tools: tools.map((tool) => (long.includes(tool) ? { ...tool, description: `${tool.description.split('\n')[0]!.slice(0, CLAUDE_READS / 2)}\n\nHow to use it is in your instructions, under "The tool ${tool.name}".` } : tool)),
        besides: long.map(({ name, description }) => `\n\n# The tool ${name}\n\n${description}`).join(''),
    };
}

/** What it hears besides when it may reach further than the canvas. */
export const outside = (folder: string) => `

You also have your own tools, and you work in ${folder} on this computer. Use them when what they ask for is there: a file, a recording, a script, another program. What is on the canvas is changed with the tools of Openjammer alone, which are the ones described above, never by editing its files.`;

/** What stands before a sound it asked for. */
export const HEARD = 'This is what `listen` heard. Go on with what you are at.';

/** For one that has ears: it may have been told, or have said, that it has none. */
const EARS = `

You can hear. What \`listen\` gives reaches you as sound, a part of the song or all of it, and you judge it with your ears as a producer does. What you said before about not hearing holds no more.`;

/** This account's assistant, as it is told and equipped now. */
export function wayOf(account: Account, system: string, all: readonly AskTool[]): Way {
    const who = programOf(account.service)!;
    const { tools, besides } = short(who, all);
    const { folder, unasked } = useReach.getState();
    const instructions = system + besides + (hears(account) && who !== 'pi' ? EARS : '') + called(who) + (folder ? outside(folder) : '');
    const mind = mindOf(account);
    // Codex is told how long to think with each thing it is asked.
    const key = JSON.stringify([who, mind.model, who === 'codex' ? '' : mind.level, folder, unasked, instructions, tools.map(({ name }) => name)]);
    return { who, key, mind, instructions, tools };
}

/** What it runs on now. */
export function mindOf(account: Account): Mind {
    return { model: account.model, level: levelOf(account) };
}

/** Have it up for the next ask. */
export async function readyAssistant(account: Account, system: string, tools: readonly AskTool[]): Promise<void> {
    await lookForAssistants();
    ready(wayOf(account, system, tools));
}

// Another one does the asking from now on, or nobody.
useAccount.subscribe(({ account }, before) => {
    if (account?.service !== before.account?.service) letGo();
});

export async function talkWithAssistant(account: Account, system: string, tools: readonly AskTool[]): Promise<Conversation> {
    // How far it may reach is asked each time: it is the app that knows.
    await lookForAssistants();
    const way = wayOf(account, system, tools);
    const { who } = way;
    const standing = await take(way).catch((error: unknown) => {
        throw whyNot(who, error instanceof Error ? error.message : String(error));
    });
    const { pipe, dialect } = standing;
    const over = new AbortController();
    /** What it wants and nobody has taken yet. */
    const wants: Array<{ call: Call } | { done: string | undefined } | { failed: string }> = [];
    const answers = new Map<string, (ok: boolean, text: string) => void>();
    const ears = hears(account) ? dialect.ears : undefined;
    let calls = 0;
    let said = '';
    /** It answered to the end: it can be asked the next thing. */
    let whole = false;
    let onText: ((delta: string) => void) | undefined;
    let wake = () => {};
    const want = (one: (typeof wants)[number]) => {
        wants.push(one);
        wake();
    };
    const uses = (name: string, args: Record<string, unknown> | null, answer: (ok: boolean, text: string) => void) => {
        const id = String(++calls);
        answers.set(id, answer);
        want({ call: { id, name, args } });
    };

    standing.hear((from) => {
        if (over.signal.aborted) return;
        if ('ended' in from) return want({ failed: from.ended });
        if ('call' in from) {
            const { call, name, args } = from;
            if (name !== ALLOW) return uses(name, args, (ok, text) => pipe.answer(call, ok, text));
            const input = (args?.input ?? {}) as Record<string, unknown>;
            const what = input.command ?? input.file_path ?? input.url ?? JSON.stringify(input);
            return void ask(NAMES[who], `${String(args?.tool_name ?? '')}: ${String(what)}`, over.signal).then((yes) => pipe.answer(call, yes, ''));
        }
        for (const meant of from.meant) {
            if ('text' in meant) {
                said += meant.text;
                onText?.(meant.text);
            } else if ('anew' in meant) said = '';
            else if ('tool' in meant) uses(meant.tool, meant.args, (ok, text) => pipe.say(meant.answer(ok, text)));
            else if ('may' in meant) void (meant.may ? ask(NAMES[who], meant.may, over.signal) : Promise.resolve(false)).then((yes) => pipe.say(meant.answer(yes)));
            else want(meant);
        }
    });

    const end = () => {
        if (over.signal.aborted) return;
        over.abort();
        standing.back(whole);
    };
    return {
        name: standing.name,
        told: standing.told,
        hears: ears?.told,
        say: (text, sound) => dialect.ask(text, sound).forEach(pipe.say),
        answer: (results) => {
            for (const { id, ok, text, sound } of results) {
                answers.get(id)?.(ok, text);
                answers.delete(id);
                if (sound) ears?.give(HEARD, sound).forEach(pipe.say);
            }
        },
        next: async (signal, hears): Promise<Reply> => {
            signal.throwIfAborted();
            onText = hears;
            while (!wants.length) {
                await new Promise<void>((resolve) => {
                    wake = resolve;
                    signal.addEventListener('abort', () => resolve(), { once: true });
                });
                if (signal.aborted) {
                    end();
                    signal.throwIfAborted();
                }
            }
            const one = wants.shift()!;
            if ('call' in one) return { text: said, calls: [one.call] };
            if ('failed' in one) throw whyNot(who, one.failed);
            whole = true;
            return { text: one.done ?? said, calls: [] };
        },
        end,
    };
}
