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
