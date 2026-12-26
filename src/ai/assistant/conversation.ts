/**
 * An ask carried out by the person's own Claude Code, Codex, Pi or Antigravity. To the rest
 * of the page it is a conversation like one with a service (`ask/talk.ts`): it
 * says words and uses tools, and the page carries those out.
 *
 * Starting one takes seconds, so the next one is started ahead and waits. Each
 * ask has one of its own: several can run at once, and none is slowed by what
 * was said an hour ago.
 */

import { levelOf, useAccount, type Account } from '../ask/account';
import { TalkError, type Call, type Conversation, type Reply } from '../ask/talk';
import type { AskTool } from '../ask/toolbox';
import { ask } from './allow';
import { DIALECTS } from './dialects';
import { NAMES, programOf, SIGN_IN } from './programs';
import { lookForAssistants, openAssistant, useReach, type FromAssistant, type Mind, type Pipe, type Program } from './shell';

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

interface Started {
    pipe: Pipe;
    hear: (listener: (from: FromAssistant) => void) => void;
}

function start(who: Program, mind: Mind, instructions: string, tools: readonly AskTool[]): Promise<Started> {
    let listener: ((from: FromAssistant) => void) | undefined;
    const before: FromAssistant[] = [];
    return openAssistant(who, mind, instructions, tools, (from) => (listener ? listener(from) : before.push(from))).then((pipe) => ({
        pipe,
        hear: (to) => {
            listener = to;
            before.splice(0).forEach(to);
        },
    }));
}

let spare: { key: string; started: Promise<Started> } | undefined;

/** One that was started ahead, when it is one like this. */
function take(key: string, fresh: () => Promise<Started>): Promise<Started> {
    const ready = spare;
    spare = undefined;
    if (ready?.key === key) return ready.started.catch(fresh);
    void ready?.started.then(({ pipe }) => pipe.close(), () => {});
    return fresh();
}

function ways(account: Account, system: string, all: readonly AskTool[]) {
    const who = programOf(account.service)!;
    const { tools, besides } = short(who, all);
    const { folder, unasked } = useReach.getState();
    const instructions = system + besides + called(who) + (folder ? outside(folder) : '');
    const mind = mindOf(account);
    const key = JSON.stringify([who, mind, folder, unasked, instructions, tools.map(({ name }) => name)]);
    return { who, instructions, key, fresh: () => start(who, mind, instructions, tools) };
}

/** What it runs on now. */
export function mindOf(account: Account): Mind {
    return { model: account.model, level: levelOf(account) };
}

/** Have one ready for the next ask. */
export async function readyAssistant(account: Account, system: string, tools: readonly AskTool[]): Promise<void> {
    await lookForAssistants();
    const { key, fresh } = ways(account, system, tools);
    if (spare?.key === key) return;
    void spare?.started.then(({ pipe }) => pipe.close(), () => {});
    const started = fresh();
    spare = { key, started };
    // Why it does not start is said to who asks.
    started.catch(() => spare?.started === started && (spare = undefined));
}

export function letSpareGo(): void {
    void spare?.started.then(({ pipe }) => pipe.close(), () => {});
    spare = undefined;
}

// Another one does the asking from now on, or nobody.
useAccount.subscribe(({ account }, before) => {
    if (account?.service !== before.account?.service) letSpareGo();
});

export async function talkWithAssistant(account: Account, system: string, tools: readonly AskTool[]): Promise<Conversation> {
    // How far it may reach is asked each time: it is the app that knows.
    await lookForAssistants();
    const { who, instructions, key, fresh } = ways(account, system, tools);
    const { pipe, hear } = await take(key, fresh).catch((error: unknown) => {
        throw whyNot(who, error instanceof Error ? error.message : String(error));
    });
    const dialect = DIALECTS[who]();
    const over = new AbortController();
    /** What it wants and nobody has taken yet. */
    const wants: Array<{ call: Call } | { done: string | undefined } | { failed: string }> = [];
    const answers = new Map<string, (ok: boolean, text: string) => void>();
    let calls = 0;
    let said = '';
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

    hear((from) => {
        if ('ended' in from) return want({ failed: from.ended });
        if ('call' in from) {
            const { call, name, args } = from;
            if (name !== ALLOW) return uses(name, args, (ok, text) => pipe.answer(call, ok, text));
            const input = (args?.input ?? {}) as Record<string, unknown>;
            const what = input.command ?? input.file_path ?? input.url ?? JSON.stringify(input);
            return void ask(NAMES[who], `${String(args?.tool_name ?? '')}: ${String(what)}`, over.signal).then((yes) => pipe.answer(call, yes, ''));
        }
        for (const meant of dialect.hear(from.line)) {
            if ('text' in meant) {
                said += meant.text;
                onText?.(meant.text);
            } else if ('anew' in meant) said = '';
            else if ('tool' in meant) uses(meant.tool, meant.args, (ok, text) => pipe.say(meant.answer(ok, text)));
            else if ('may' in meant) void (meant.may ? ask(NAMES[who], meant.may, over.signal) : Promise.resolve(false)).then((yes) => pipe.say(meant.answer(yes)));
            else want(meant);
        }
        dialect.later?.().forEach(pipe.say);
    });
    dialect.begin(instructions, tools, mindOf(account)).forEach(pipe.say);

    const end = () => {
        if (over.signal.aborted) return;
        over.abort();
        pipe.close();
    };
    return {
        say: (text, sound) => dialect.ask(text, sound).forEach(pipe.say),
        answer: (results) => {
            for (const { id, ok, text } of results) {
                answers.get(id)?.(ok, text);
                answers.delete(id);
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
            return { text: one.done ?? said, calls: [] };
        },
        end: () => {
            end();
            // The next ask finds one that is up already.
            void readyAssistant(account, system, tools).catch(() => {});
        },
    };
}
