/** An ask carried out by a program of the person's, with the desktop app and the program played by a script. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Account } from '../../ask/account';
import { runAsk, type LoopWork } from '../../ask/loop';
import type { AskTool } from '../../ask/toolbox';
import { useQuestions } from '../allow';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- what three programs write, read word by word
type Line = Record<string, any>;

/** The app: `program` hears each line and gives back what it writes. */
function app(program: (line: Line, write: (from: Line) => void) => void, more: Record<string, (args: Line) => unknown> = {}) {
    let tell: (payload: Line) => void = () => {};
    let count = 0;
    const did: Array<[string, Line]> = [];
    vi.stubGlobal('__TAURI__', {
        core: {
            invoke: async (command: string, args: Line = {}) => {
                did.push([command, args]);
                if (more[command]) return more[command](args);
                if (command === 'assistant_state') return { here: ['claude', 'codex', 'pi'], folder: null, unasked: false };
                if (command === 'assistant_open') return { id: ++count, on: false };
                if (command === 'assistant_say') program(args.line, (from) => tell({ id: args.id, ...from }));
                return null;
            },
        },
        event: { listen: async (_: string, handler: (event: { payload: Line }) => void) => ((tell = (payload) => handler({ payload })), () => {}) },
    });
    return { did, tell: (payload: Line) => tell(payload), said: () => did.flatMap(([command, args]) => (command === 'assistant_say' ? [args.line as Line] : [])) };
}

const work = (service: Account['service'], more: Partial<LoopWork> = {}): LoopWork => ({
    account: { service, key: '', model: 'm' },
    tools: [{ name: 'edit', description: 'Edits.', parameters: { type: 'object', properties: {}, additionalProperties: false } }],
    kinds: '',
    patch: '',
    ask: { words: 'louder' },
    before: [],
    run: async () => ({ ok: true, text: 'ok', touched: ['osc'], changed: true }),
    signal: new AbortController().signal,
    ...more,
});

// One page has one line to the app: the module keeps it.
let conversation: typeof import('../conversation');
let run: typeof runAsk;
let letGo: () => void;
beforeEach(async () => {
    vi.resetModules();
    conversation = await import('../conversation');
    ({ runAsk: run } = await import('../../ask/loop'));
    ({ letGo } = await import('../standing'));
});
afterEach(() => {
    letGo();
    localStorage.clear();
    vi.unstubAllGlobals();
    useQuestions.setState({ questions: [] });
});

it('tells Claude Code in its instructions what it would cut off a long tool, and leaves the others theirs', () => {
    const long: AskTool = { ...work('claudecode').tools[0]!, description: `Edits.\n${'more '.repeat(2_000)}the end` };
    const brief = { ...long, name: 'look' as const, description: 'Looks.' };
    const { tools, besides } = conversation.short('claude', [long, brief]);
    expect(tools.map(({ description }) => description)).toEqual(['Edits.\n\nHow to use it is in your instructions, under "The tool edit".', 'Looks.']);
    expect(besides).toContain('# The tool edit\n\nEdits.');
    expect(besides).toMatch(/the end$/);
    expect(conversation.short('codex', [long, brief])).toEqual({ tools: [long, brief], besides: '' });
});

it('has Claude Code use a tool of the page and say what is there', async () => {
    const heard: string[] = [];
    const here = app((line, write) => {
        if (line.type !== 'user') return;
        write({ line: { type: 'system', subtype: 'init' } });
        write({ line: { type: 'stream_event', event: { type: 'message_start' } } });
        write({ call: 5, name: 'edit', args: { lines: 'a' } });
    }, {
        assistant_answer: ({ call, ok, text }) => {
            expect([call, ok, text]).toEqual([5, true, 'ok']);
            here.tell({ id: 1, line: { type: 'stream_event', event: { type: 'message_start' } } });
            here.tell({ id: 1, line: { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Louder' } } } });
            here.tell({ id: 1, line: { type: 'stream_event', parent_tool_use_id: 'x', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'a helper' } } } });
            here.tell({ id: 1, line: { type: 'result', subtype: 'success', is_error: false, result: 'Louder now.' } });
        },
    });
    const done = await run(work('claudecode', { onText: (text) => heard.push(text) }));
    expect(done).toMatchObject({ text: 'Louder now.', touched: ['osc'], changed: true });
    expect(heard).toEqual(['Louder']);
    // It stays, for the next ask.
    expect(here.did.map(([command]) => command)).not.toContain('assistant_close');
});

it('gives Codex its tools and what was said as a sound, and answers its call', async () => {
    const here = app((line, write) => {
        if (line.method === 'thread/start') write({ line: { id: line.id, result: { thread: { id: 't1' } } } });
        if (line.method === 'turn/start') write({ line: { id: 90, method: 'item/tool/call', params: { tool: 'edit', arguments: { lines: 'a' } } } });
        if (line.id === 90) {
            write({ line: { method: 'item/started', params: { item: { type: 'agentMessage' } } } });
            write({ line: { method: 'item/agentMessage/delta', params: { delta: 'Louder.' } } });
            write({ line: { method: 'turn/completed', params: { turn: { status: 'completed', error: null } } } });
        }
    });
    const done = await run(work('codex', { ask: { words: '', sound: 'data:audio/wav;base64,AA' } }));
    expect(done.text).toBe('Louder.');
    const [first, second, start, turn, answer] = here.said();
    expect([first!.method, second!.method]).toEqual(['initialize', 'initialized']);
    expect(start!.params.dynamicTools[0]).toMatchObject({ type: 'function', name: 'edit', inputSchema: { type: 'object' } });
    expect(turn!.params).toMatchObject({ threadId: 't1', input: [{ type: 'text' }, { type: 'audio', url: 'data:audio/wav;base64,AA' }] });
    expect(turn!.params.input[0].text).toContain('They say what you hear');
    expect(answer).toEqual({ id: 90, result: { success: true, contentItems: [{ type: 'inputText', text: 'ok' }] } });
});

it('sends Codex what a tool heard as something they say, for it passes no sound of a tool on', async () => {
    const sound = { url: 'data:audio/wav;base64,BB', about: 'x' };
    const here = app((line, write) => {
        if (line.method === 'thread/start') write({ line: { id: line.id, result: { thread: { id: 't1' } } } });
        if (line.method === 'turn/start' && !String(line.params.input[0].text).startsWith('This is what `listen`')) write({ line: { id: 90, method: 'item/tool/call', params: { tool: 'listen', arguments: {} } } });
        else if (line.method === 'turn/start') write({ line: { method: 'turn/completed', params: { turn: { status: 'completed', error: null } } } });
    });
    await run(work('codex', { account: { service: 'codex', model: 'gpt-6.3-astra' } as never, run: async () => ({ ok: true, text: 'Bars 1 to 2.', sound }) }));
    const [answer, turn] = here.said().slice(-2);
    expect(answer!.result.contentItems[0].text).toBe('You hear this yourself: the sound comes to you as the next message.\nBars 1 to 2.');
    expect(turn!.params).toMatchObject({ threadId: 't1', input: [{ type: 'text' }, { type: 'audio', url: sound.url }] });
});

it('gives Antigravity what a tool heard once its turn is over, and it goes on from there', async () => {
    const sound = { url: 'data:audio/wav;base64,BB', about: 'x' };
    let prompts = 0;
    const here = app((line, write) => {
        const says = (text: string) => write({ line: { method: 'session/update', params: { update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } } });
        if (line.method === 'initialize') write({ line: { id: line.id, result: {} } });
        if (line.method === 'session/new') write({ line: { id: line.id, result: { sessionId: 's' } } });
        if (line.method === 'session/prompt' && ++prompts === 1) write({ call: 5, name: 'listen', args: {} });
        else if (line.method === 'session/prompt') {
            says('The bass is late.');
            write({ line: { id: line.id, result: { stopReason: 'end_turn' } } });
        }
    }, {
        assistant_answer: () => {
            const { id } = here.said().find(({ method }) => method === 'session/prompt')!;
            setTimeout(() => here.tell({ id: 1, line: { id, result: { stopReason: 'end_turn' } } }));
        },
    });
    const done = await run(work('antigravity', { account: { service: 'antigravity', model: 'gemini-4-neon' } as never, run: async () => ({ ok: true, text: 'Bars 1 to 2.', sound }) }));
    expect(done.text).toBe('The bass is late.');
    expect(here.said().at(-1)!.params.prompt).toEqual([{ type: 'text', text: expect.stringContaining('`listen` heard') as string }, { type: 'audio', mimeType: 'audio/wav', data: 'BB' }]);
});

it('asks the person before Pi acts on the computer, and tells it what they said', async () => {
    const { useQuestions } = await import('../allow');
    const here = app((line, write) => {
        if (line.type === 'prompt') write({ line: { type: 'extension_ui_request', id: 'q', method: 'confirm', title: 'bash', message: 'rm x' } });
        if (line.type === 'extension_ui_response') {
            write({ line: { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'I left it.' } } });
            write({ line: { type: 'agent_settled' } });
        }
    });
    const done = run(work('pi'));
    await vi.waitFor(() => expect(useQuestions.getState().questions[0]).toMatchObject({ name: 'Pi', what: 'bash: rm x' }));
    useQuestions.getState().questions[0]!.answer(false);
    expect((await done).text).toBe('I left it.');
    expect(here.said().at(-1)).toEqual({ type: 'extension_ui_response', id: 'q', confirmed: false });
    expect(useQuestions.getState().questions).toEqual([]);
});

it('gives Antigravity its words and the sound, and tells it what the person said', async () => {
    const { useQuestions } = await import('../allow');
    const here = app((line, write) => {
        if (line.method === 'initialize') write({ line: { id: line.id, result: {} } });
        if (line.method === 'session/new') write({ line: { id: line.id, result: { sessionId: 's' } } });
        if (line.method === 'session/prompt') write({ line: { id: 0, method: 'session/request_permission', params: { toolCall: { name: 'run_command', rawInput: { CommandLine: 'ls' } }, options: [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'n', kind: 'reject_once' }] } } });
        if (line.id === 0) write({ line: { id: here.said().find(({ method }) => method === 'session/prompt')!.id, result: { stopReason: 'end_turn' } } });
    });
    const done = run(work('antigravity', { ask: { words: '', sound: 'data:audio/wav;base64,AA' } }));
    await vi.waitFor(() => expect(useQuestions.getState().questions[0]).toMatchObject({ name: 'Antigravity', what: 'run_command: ls' }));
    useQuestions.getState().questions[0]!.answer(false);
    expect((await done).text).toBe('I left it, as you said no.');
    expect(here.said().map(({ method }) => method)).toEqual(['initialize', 'session/new', 'session/set_model', 'session/prompt', undefined]);
    expect(here.said()[2]!.params).toEqual({ sessionId: 's', modelId: 'm' });
    expect(here.said()[3]!.params.prompt[1]).toEqual({ type: 'audio', mimeType: 'audio/wav', data: 'AA' });
    expect(here.said().at(-1)!.result.outcome).toEqual({ outcome: 'selected', optionId: 'n' });
});

it('says in words why it does not work, and that it is about the account when it is', async () => {
    app((line, write) => line.type === 'user' && write({ line: { type: 'result', subtype: 'success', is_error: true, result: 'Not logged in · Please run /login' } }));
    await expect(run(work('claudecode'))).rejects.toMatchObject({ account: true, message: expect.stringContaining('Claude Code is not signed in') as string });
});

it('ends the program when the person stops the ask, and a question it had is a no', async () => {
    const { useQuestions } = await import('../allow');
    const stop = new AbortController();
    const here = app((line, write) => line.type === 'user' && write({ call: 1, name: 'allow', args: { tool_name: 'Bash', input: { command: 'ls' } } }));
    const asked = run(work('claudecode', { signal: stop.signal }));
    await vi.waitFor(() => expect(useQuestions.getState().questions[0]?.what).toBe('Bash: ls'));
    stop.abort();
    await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
    expect(here.did).toContainEqual(['assistant_close', { id: 1 }]);
    expect(useQuestions.getState().questions).toEqual([]);
});

/** Codex as a script: it says `Yes.` to each thing it is asked, when it is let. */
function codex(more: Record<string, (args: Line) => unknown> = {}, wait: () => Promise<void> = async () => {}) {
    return app((line, write) => {
        if (line.method === 'thread/start') write({ line: { id: line.id, result: { thread: { id: 't' } } } });
        if (line.method === 'turn/start') void wait().then(() => {
            write({ line: { method: 'item/agentMessage/delta', params: { delta: 'Yes.' } } });
            write({ line: { method: 'turn/completed', params: { turn: { status: 'completed' } } } });
        });
    }, more);
}
const asked = (here: ReturnType<typeof app>) => here.said().filter(({ method }) => method === 'turn/start').map(({ params }) => String(params.input[0].text));
const opened = (here: ReturnType<typeof app>) => here.did.flatMap(([command, args]) => (command === 'assistant_open' ? [args.begin as string] : []));

it('goes on in one conversation, and is told only what it does not know', async () => {
    const here = codex();
    const patch = 'node osc audio.saw';
    const first = await run(work('codex', { patch }));
    expect(first.in).toMatch(/^codex /);
    const before = [{ words: 'louder', answer: 'Yes.', touched: [], in: first.in }, { words: 'by another', answer: 'Done.', touched: [] }];
    await run(work('codex', { patch, before, ask: { words: 'more' } }));
    await run(work('codex', { patch, before: [{ ...before[0]!, undone: true }], ask: { words: 'again' } }));
    expect(opened(here)).toEqual(['on']);
    const [one, two, three] = asked(here);
    expect(one).toContain(patch);
    expect(two).not.toContain(patch);
    expect(two).toContain('by another');
    expect(two).not.toContain('"louder"');
    expect(three).toContain('They took this back');
});

it('is another conversation in another folder, and the same one again back in the first', async () => {
    let folder = '/a';
    let count = 0;
    codex({ assistant_state: () => ({ here: ['codex'], folder, unasked: false }), assistant_open: () => ({ id: ++count, on: count > 2 }) });
    const [a, b] = [await run(work('codex')), (folder = '/b', await run(work('codex')))];
    folder = '/a';
    const again = await run(work('codex'));
    expect(b.in).not.toBe(a.in);
    expect(again.in).toBe(a.in);
});

it('asks one beside it while it is at something', async () => {
    let go = () => {};
    const here = codex({}, () => new Promise<void>((resolve) => { const last = go; go = () => (last(), resolve()); }));
    const [one, two] = [run(work('codex')), run(work('codex', { ask: { words: 'and this' } }))];
    await vi.waitFor(() => expect(asked(here)).toHaveLength(2));
    go();
    expect((await one).in).toMatch(/^codex /);
    expect((await two).in).toBe('');
    expect(opened(here).sort()).toEqual(['aside', 'on']);
    const beside = here.did.filter(([command]) => command === 'assistant_open').findIndex(([, { begin }]) => begin === 'aside') + 1;
    await vi.waitFor(() => expect(here.did.filter(([command]) => command === 'assistant_close')).toEqual([['assistant_close', { id: beside }]]));
});

it('begins anew where the last conversation is gone', async () => {
    let starts = 0;
    const here = app((line, write) => {
        if (line.method === 'thread/start') write({ line: starts === 1 ? { id: line.id, error: { message: 'no rollout found' } } : { id: line.id, result: { thread: { id: 't' } } } });
        if (line.method === 'turn/start') write({ line: { method: 'turn/completed', params: { turn: { status: 'completed' } } } });
    }, { assistant_open: () => ({ id: ++starts, on: starts === 1 }) });
    localStorage.setItem('openjammer.assistant.talk.codex', 'codex old');
    const { in: name } = await run(work('codex'));
    expect(opened(here)).toEqual(['on', 'anew']);
    expect(name).not.toBe('codex old');
});

it('is ended where it never comes up and they do not wait for it any more', async () => {
    let up = false;
    const here = app((line, write) => {
        if (line.method === 'thread/start' && up) write({ line: { id: line.id, result: { thread: { id: 't' } } } });
        if (line.method === 'turn/start') write({ line: { method: 'turn/completed', params: { turn: { status: 'completed' } } } });
    }, { assistant_open: () => ({ id: up ? 2 : 1, on: true }) });
    const stop = new AbortController();
    const done = run(work('codex', { signal: stop.signal }));
    await vi.waitFor(() => expect(here.said().at(-1)?.method).toBe('thread/start'));
    stop.abort();
    await expect(done).rejects.toMatchObject({ name: 'AbortError' });
    expect(here.did).toContainEqual(['assistant_close', { id: 1 }]);
    // The next ask is not kept waiting by it, and goes on in the same one.
    up = true;
    await run(work('codex'));
    expect(opened(here)).toEqual(['on', 'on']);
});

it('does not wait for one that stood by and never came up', async () => {
    const here = app((line, write) => {
        if (line.type === 'user') write({ line: { type: 'result', subtype: 'success', is_error: false, result: 'Yes.' } });
    });
    await conversation.readyAssistant(work('codex').account, '', work('codex').tools);
    await vi.waitFor(() => expect(here.said().at(-1)?.method).toBe('thread/start'));
    expect((await run(work('claudecode'))).text).toBe('Yes.');
    expect(here.did).toContainEqual(['assistant_close', { id: 1 }]);
});

it('starts again where it was after it was stopped in the middle', async () => {
    const here = codex({}, () => new Promise(() => {}));
    const stop = new AbortController();
    const done = run(work('codex', { signal: stop.signal }));
    await vi.waitFor(() => expect(asked(here)).toHaveLength(1));
    stop.abort();
    await expect(done).rejects.toThrow();
    await vi.waitFor(() => expect(opened(here)).toEqual(['on', 'on']));
    const order = here.did.map(([command]) => command).filter((command) => /open|close/.test(command));
    expect(order).toEqual(['assistant_open', 'assistant_close', 'assistant_open']);
});
