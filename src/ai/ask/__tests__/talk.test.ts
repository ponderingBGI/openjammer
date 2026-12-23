/** A conversation over the Responses API: what goes out each turn, and what is made of what comes back. */

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Account } from '../account';
import { startConversation, TalkError } from '../talk';
import { ASK_TOOLS } from '../toolbox';

const ACCOUNT: Account = { service: 'openrouter', key: 'k', model: 'm' };
const sent: Array<Record<string, unknown>> = [];

/** A service that answers each turn with these pieces of text, cut wherever a network may cut them. */
function service(...turns: Array<string[] | Response>): void {
    sent.length = 0;
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
        sent.push(JSON.parse(init.body as string) as Record<string, unknown>);
        const turn = turns[sent.length - 1]!;
        if (turn instanceof Response) return turn;
        return new Response(new ReadableStream({
            start(stream) {
                for (const piece of turn) stream.enqueue(new TextEncoder().encode(piece));
                stream.close();
            },
        }));
    });
}
const event = (value: unknown) => `data: ${JSON.stringify(value)}\n\n`;
const next = async (talk: Awaited<ReturnType<typeof startConversation>>, onText: (text: string) => void = () => {}) => talk.next(new AbortController().signal, onText);

afterEach(() => vi.unstubAllGlobals());

describe('a conversation', () => {
    it('hears the words as they come, however the stream is cut', async () => {
        const whole = event({ type: 'response.output_text.delta', delta: 'Slow ' }) + event({ type: 'response.output_text.delta', delta: 'filter.' })
            + event({ type: 'response.completed', response: { output: [{ type: 'message', content: [{ type: 'output_text', text: 'Slow filter.' }] }] } });
        service([whole.slice(0, 9), whole.slice(9, 70), whole.slice(70)]);
        const talk = await startConversation(ACCOUNT, 'system', ASK_TOOLS);
        talk.say('slower');
        const heard: string[] = [];
        expect(await next(talk, (text) => heard.push(text))).toEqual({ text: 'Slow filter.', calls: [] });
        expect(heard).toEqual(['Slow ', 'filter.']);
    });

    it('sends back everything the model wrote, untouched, with the answers after it', async () => {
        const thought = { type: 'reasoning', id: 'r1', encrypted_content: 'sealed' };
        const call = { type: 'function_call', id: 'f1', call_id: 'c1', name: 'edit', arguments: '{"lines":"del osc"}' };
        const items = [event({ type: 'response.output_item.done', item: thought }), event({ type: 'response.output_item.done', item: call })];
        // OpenAI leaves the last event's list empty when nothing is stored.
        service([...items, event({ type: 'response.completed', response: { output: [] } })], [event({ type: 'response.completed', response: { output: [{ type: 'message', content: [] }] } })]);
        const talk = await startConversation(ACCOUNT, 'system', ASK_TOOLS);
        talk.say('take it away');
        expect((await next(talk)).calls).toEqual([{ id: 'c1', name: 'edit', args: { lines: 'del osc' } }]);
        talk.answer([{ id: 'c1', ok: false, text: 'there is no osc' }]);
        await next(talk);
        expect(sent[1]!.input).toEqual([{ role: 'user', content: 'take it away' }, thought, call, { type: 'function_call_output', call_id: 'c1', output: 'Failed: there is no osc' }]);
        expect(sent[1]!.store).toBe(false);
    });

    it('gives no arguments for a call that is not whole', async () => {
        service([event({ type: 'response.completed', response: { output: [{ type: 'function_call', call_id: 'c', name: 'edit', arguments: '{"lines":"del' }] } })]);
        expect((await next(await startConversation(ACCOUNT, '', []))).calls).toEqual([{ id: 'c', name: 'edit', args: null }]);
    });

    it.each([
        ['a key that is not taken', new Response('{}', { status: 401 }), true],
        ['an account with nothing on it', new Response('{}', { status: 402 }), true],
        ['a service in trouble', new Response('no json', { status: 503 }), false],
        ['a stream that breaks off', [event({ type: 'response.output_text.delta', delta: 'Slo' })], false],
        ['a failure in the stream', [event({ type: 'response.failed', response: { error: { message: 'gone' } } })], false],
    ])('says so for %s', async (_what, turn, account) => {
        service(turn);
        const failed = await next(await startConversation(ACCOUNT, '', [])).catch((error: unknown) => error);
        expect(failed).toBeInstanceOf(TalkError);
        expect(failed).toMatchObject({ account });
    });
});

describe('on a ChatGPT plan', () => {
    const PLAN: Account = { service: 'chatgpt', key: '', model: 'gpt' };
    const token = vi.fn();
    const signedIn = () => vi.stubGlobal('__TAURI__', { core: { invoke: token } });

    it('takes a fresh token for each request, and sends only what a plan takes', async () => {
        token.mockReset().mockResolvedValueOnce('one').mockResolvedValueOnce('two');
        signedIn();
        const call = { type: 'function_call', call_id: 'c1', namespace: 'openjammer', name: 'edit', arguments: '{}' };
        const keys: unknown[] = [];
        service([event({ type: 'response.completed', response: { output: [call] } })], [event({ type: 'response.completed', response: { output: [] } })]);
        const answer = globalThis.fetch;
        vi.stubGlobal('fetch', (url: string, init: RequestInit) => {
            keys.push((init.headers as Record<string, string>).Authorization);
            return answer(url, init);
        });
        const talk = await startConversation(PLAN, 'system', ASK_TOOLS);
        talk.say('hello');
        expect((await next(talk)).calls).toEqual([{ id: 'c1', name: 'edit', args: {} }]);
        await next(talk);
        expect(keys).toEqual(['Bearer one', 'Bearer two']);
        expect(sent[0]).toMatchObject({ store: false, stream: true, tools: [{ type: 'namespace', name: 'openjammer' }] });
        expect((sent[0]!.tools as Array<{ tools: unknown[] }>)[0]!.tools).toHaveLength(ASK_TOOLS.length);
        expect(sent[0]).not.toHaveProperty('max_output_tokens');
    });

    const limit = { code: 'subscription_sharing_usage_limit_exceeded', message: 'no' };
    it.each([
        ['its limit', new Response(JSON.stringify({ error: limit }), { status: 429 }), false, true],
        ['its limit, found out later', [event({ type: 'response.failed', response: { error: limit } })], false, true],
        ['a plan that may not', new Response(JSON.stringify({ error: { code: 'subscription_sharing_user_not_eligible' } }), { status: 403 }), true, false],
        ['trouble', new Response('{"detail":"no"}', { status: 503 }), false, false],
    ])('says so for %s, with the page to change it where there is one', async (_what, turn, account, page) => {
        token.mockReset().mockResolvedValue('one');
        signedIn();
        service(turn);
        const failed = (await next(await startConversation(PLAN, '', [])).catch((error: unknown) => error)) as TalkError;
        expect(failed).toBeInstanceOf(TalkError);
        expect([failed.account, failed.link !== undefined]).toEqual([account, page]);
    });

    it('asks for a new sign-in when the old one is over', async () => {
        token.mockReset().mockResolvedValue(null);
        signedIn();
        service();
        await expect(next(await startConversation(PLAN, '', []))).rejects.toMatchObject({ account: true });
        expect(sent).toHaveLength(0);
    });
});
