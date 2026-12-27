/** A voice call with Codex, with the app and Codex played by a script. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CallWork, Turn } from '../call';

type Payload = Record<string, unknown>;

function app(folder: string | null = '/work') {
    const listeners = new Map<string, (payload: Payload) => void>();
    const said: Payload[] = [];
    const invoked: string[] = [];
    vi.stubGlobal('__TAURI__', {
        core: {
            invoke: async (command: string, args?: Payload) => {
                invoked.push(command);
                if (command === 'assistant_state') return { here: ['codex'], folder, unasked: false };
                if (command === 'assistant_open') return { id: 1, on: false };
                if (command === 'assistant_call_open') return { line: 7, sdp: 'offer' };
                if (command === 'assistant_call_answer') said.push({ answered: args!.sdp });
                if (command === 'assistant_say') said.push(args!.line as Payload);
                return undefined;
            },
        },
        event: { listen: async (name: string, hear: (event: { payload: Payload }) => void) => (listeners.set(name, (payload) => hear({ payload })), () => {}) },
    });
    return {
        said,
        invoked,
        thread: () => said.find(({ method }) => method === 'thread/start'),
        codex: (line: Payload) => listeners.get('assistant')!({ id: 1, line }),
        line: (from: Payload) => listeners.get('assistant-call')!(from),
    };
}

function work(): CallWork & { heard: unknown[] } {
    const heard: unknown[] = [];
    const turn: Turn = {
        more: (words) => heard.push(['more', words]),
        run: async (name, args) => (heard.push(['run', name, args]), { ok: true, text: 'ok' }),
        text: () => {},
        done: (text) => heard.push(['done', text]),
        failed: (why) => heard.push(['failed', why]),
        left: () => heard.push('left'),
    };
    return {
        heard,
        account: { service: 'codex', key: '', model: 'astra' } as never,
        system: 'Play.',
        tools: [],
        now: () => '<patch>\n(empty)\n</patch>',
        rate: 44_100,
        onUp: () => heard.push('up'),
        onVoice: (sound) => heard.push(['voice', sound]),
        onWords: (who, words) => heard.push([who, words]),
        onTurn: (words) => (heard.push(['turn', words]), turn),
        onEnd: (why) => heard.push(['end', why]),
    };
}

// One page has one line to the app: the module keeps it.
let holdCall: typeof import('../call').holdCall;
let readyAssistant: typeof import('../conversation').readyAssistant;
beforeEach(async () => {
    vi.resetModules();
    ({ holdCall } = await import('../call'));
    ({ readyAssistant } = await import('../conversation'));
});
afterEach(() => { vi.unstubAllGlobals(); localStorage.clear(); });

it('hands on what is to be done, and says what came of it', async () => {
    const { said, thread, codex, line, invoked } = app();
    const doing = work();
    // It stands by before anybody calls, and one call takes it.
    await readyAssistant(doing.account, doing.system, doing.tools);
    await vi.waitFor(() => expect(thread()).toBeDefined());
    codex({ id: thread()!.id, result: { thread: { id: 't' } } });
    const call = await holdCall(doing);
    expect(invoked.filter((command) => command === 'assistant_open')).toHaveLength(1);
    expect(said.at(-1)).toMatchObject({ method: 'thread/realtime/start', params: { threadId: 't', transport: { type: 'webrtc', sdp: 'offer' } } });
    codex({ method: 'thread/realtime/sdp', params: { sdp: 'answer' } });
    expect(said.at(-1)).toEqual({ answered: 'answer' });
    line({ line: 7, up: true });
    line({ line: 6, sound: 'an old call' });
    line({ line: 7, sound: 'AAAA' });
    const asks = (words: string) => codex({ method: 'thread/realtime/itemAdded', params: { item: { type: 'handoff_request', input_transcript: words } } });
    asks(' More bass ');
    codex({ method: 'turn/started', params: {} });
    asks('and louder');
    codex({ id: 3, method: 'item/tool/call', params: { tool: 'edit', arguments: { ops: 'set' } } });
    await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ id: 3, result: { success: true } }));
    codex({ method: 'item/agentMessage/delta', params: { delta: 'More bass now.' } });
    codex({ method: 'turn/completed', params: { turn: { status: 'completed' } } });
    expect(doing.heard).toEqual(['up', ['voice', 'AAAA'], ['turn', 'More bass'], ['more', 'and louder'], ['run', 'edit', { ops: 'set' }], ['done', 'More bass now.']]);
    call.stop();
    expect(invoked).toContain('assistant_call_close');
    line({ line: 7, ended: '' });
    expect(doing.heard).not.toContainEqual(['end', expect.anything()]);
});

it('gives what a tool heard as sound to the one who does the work', async () => {
    const { said, thread, codex } = app();
    const doing = { ...work(), account: { service: 'codex', key: '', model: 'gpt-6.3-astra' } as never };
    doing.onTurn = () => ({ more: () => {}, run: async () => ({ ok: true, text: 'Bars 1 to 8.', sound: { url: 'data:audio/wav;base64,AA', about: '' } }), text: () => {}, done: () => {}, failed: () => {}, left: () => {} });
    const held = holdCall(doing);
    await vi.waitFor(() => expect(thread()).toBeDefined());
    codex({ id: thread()!.id, result: { thread: { id: 't' } } });
    await held;
    codex({ id: 3, method: 'item/tool/call', params: { tool: 'listen', arguments: {} } });
    await vi.waitFor(() => expect(said.at(-1)).toMatchObject({ method: 'turn/start', params: { threadId: 't', input: [{ type: 'text' }, { type: 'audio', url: 'data:audio/wav;base64,AA' }] } }));
    expect((said.at(-2)!.result as { contentItems: Array<{ text: string }> }).contentItems[0]!.text).toMatch(/^You hear this yourself.*\nBars 1 to 8\.$/);
});

it('thinks in a call as long as they chose last, though it stood by before', async () => {
    const { said, codex, invoked } = app();
    const doing = work();
    const { signIn, thinkAt } = await import('../../ask/account');
    signIn(doing.account);
    const { useModels } = await import('../models');
    useModels.setState({ of: { codex: [{ id: 'astra', name: 'Astra', levels: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }] }] } });
    const starts = () => said.filter(({ method }) => method === 'thread/start') as { id: number; params: { config: unknown } }[];
    await readyAssistant(doing.account, doing.system, doing.tools);
    await vi.waitFor(() => expect(starts()).toHaveLength(1));
    codex({ id: starts()[0]!.id, result: { thread: { id: 't' } } });
    thinkAt(doing.account, 'high');
    const held = holdCall(doing);
    await vi.waitFor(() => expect(starts()).toHaveLength(2));
    codex({ id: starts()[1]!.id, result: { thread: { id: 't' } } });
    await held;
    expect(starts()[1]!.params.config).toEqual({ model_reasoning_effort: 'high' });
    expect(invoked).toContain('assistant_close');
});

it('says what each of the two says as it is said', async () => {
    const { thread, codex } = app();
    const doing = work();
    const held = holdCall(doing);
    await vi.waitFor(() => expect(thread()).toBeDefined());
    codex({ id: thread()!.id, result: { thread: { id: 't' } } });
    await held;
    const says = (role: string, delta: string) => codex({ method: 'thread/realtime/transcript/delta', params: { role, delta } });
    says('user', ' ');
    says('user', ' More');
    says('assistant', ' On it');
    says('user', ' bass ');
    codex({ method: 'thread/realtime/transcript/done', params: { role: 'user', text: ' More bass , please ' } });
    says('user', ' And');
    expect(doing.heard).toEqual([['they', 'More'], ['it', 'On it'], ['they', 'More bass'], ['they', 'More bass, please'], ['they', 'And']]);
});

it('says why there is none', async () => {
    app(null);
    await expect(holdCall(work())).rejects.toThrow('only when it may use your computer');
    await expect(holdCall({ ...work(), account: { service: 'claudecode', key: '', model: 'opus' } as never })).rejects.toThrow('runs on Codex');
});

it('tells when the other side ends it, once', async () => {
    const { thread, codex } = app();
    const doing = work();
    const held = holdCall(doing);
    await vi.waitFor(() => expect(thread()).toBeDefined());
    codex({ id: thread()!.id, result: { thread: { id: 't' } } });
    await held;
    codex({ method: 'thread/realtime/error', params: { message: 'You have reached your usage limit.' } });
    codex({ method: 'thread/realtime/closed', params: {} });
    expect(doing.heard).toEqual([['end', 'You have reached your usage limit.']]);
});

it('does not have Codex start again when it turns a call down before it began', async () => {
    const { thread, codex, invoked } = app();
    const held = holdCall(work());
    await vi.waitFor(() => expect(thread()).toBeDefined());
    codex({ id: thread()!.id, result: { thread: { id: 't' } } });
    await held;
    const opened = () => invoked.filter((one) => one === 'assistant_open').length;
    expect(opened()).toBe(1);
    codex({ method: 'thread/realtime/error', params: { message: 'Not now.' } });
    await new Promise((done) => setTimeout(done, 20));
    expect(opened()).toBe(1);
    expect(invoked).not.toContain('assistant_close');
});
