/**
 * One conversation with a model, whoever serves it: Claude by its own SDK, and
 * everything else (OpenRouter, OpenAI, a server of the person's own) by the
 * Responses API. What was said is only ever added to, never edited, so each
 * service's cache and its models' reasoning carry on from turn to turn.
 */

import type AnthropicClient from '@anthropic-ai/sdk';
import { talkWithAssistant } from '../assistant/conversation';
import { programOf } from '../assistant/programs';
import { CHATGPT_USAGE, chatGptToken, type Account } from './account';
import type { AskTool } from './toolbox';

export interface Call {
    id: string;
    name: string;
    /** The arguments, or null when what the model wrote is not an object. */
    args: Record<string, unknown> | null;
}

export interface CallResult {
    id: string;
    ok: boolean;
    text: string;
    /** What it asked to hear, as a `data:` address, for a model that has ears. */
    sound?: string;
}

export interface Reply {
    text: string;
    calls: Call[];
}

export interface Conversation {
    /** `sound` is what they said, as a `data:` address, for a model that has ears. */
    say(text: string, sound?: string): void;
    answer(results: readonly CallResult[]): void;
    /** The model's next words and calls. `onText` hears the words as they come. */
    next(signal: AbortSignal, onText: (delta: string) => void): Promise<Reply>;
    /** It takes a sound with an answer, and is told so in these words. */
    hears?: string;
    /** Nothing more is asked in it. */
    end?(): void;
    /** One that goes on from ask to ask: what was asked in the one called so, it knows. */
    name?: string;
    /** What it was told last of how things are, by what it is about. */
    told?: Map<string, string>;
}

/** Why a service did not answer, for the person to read. `account` when it is about who pays, `link` when there is a page to change it. */
export class TalkError extends Error {
    readonly account: boolean;
    readonly link?: Link;
    constructor(message: string, account = false, link?: Link) {
        super(message);
        this.name = 'TalkError';
        this.account = account;
        this.link = link;
    }
}

export interface Link {
    words: string;
    url: string;
}

/** The most a model may write in one turn. */
const MOST_TOKENS = 16_000;

export async function startConversation(account: Account, system: string, tools: readonly AskTool[], signal?: AbortSignal): Promise<Conversation> {
    if (programOf(account.service)) return talkWithAssistant(account, system, tools, signal);
    return account.service === 'claude' ? claude(account, system, tools) : responses(account, system, tools);
}

function whyNot(status: number | undefined, said: string): TalkError {
    if (status === 401 || status === 403) return new TalkError('The key was not taken.', true);
    if (status === 402) return new TalkError('There is no credit left on the account.', true);
    if (status === 429) return new TalkError('The service is busy or its limit is reached. Try again in a moment.');
    if (status && status >= 500) return new TalkError('The service has trouble right now. Try again in a moment.');
    return new TalkError(said || 'The service did not answer.');
}

/** The same for a ChatGPT plan, which has limits of its own and names them. */
function whyNotThePlan(status: number | undefined, code: string | undefined): TalkError {
    if (code === 'subscription_sharing_usage_limit_exceeded') return new TalkError('Your ChatGPT limit is reached.', false, { words: 'Manage usage', url: CHATGPT_USAGE });
    if (status === 401) return new TalkError('ChatGPT asks you to sign in again.', true);
    if (status === 403 || code === 'subscription_sharing_user_not_eligible') return new TalkError('Your ChatGPT plan cannot be used here.', true);
    return whyNot(status, 'ChatGPT did not answer.');
}

// ---- Claude ---------------------------------------------------------------------------

async function claude(account: Account, system: string, tools: readonly AskTool[]): Promise<Conversation> {
    // Fetched the first time it is needed, so the app starts without it.
    const { default: Anthropic } = await import('@anthropic-ai/sdk');
    // The key is the person's own, typed into their own browser: that is what the flag allows.
    const client = new Anthropic({ apiKey: account.key, dangerouslyAllowBrowser: true, maxRetries: 2 });
    type Message = AnthropicClient.Beta.BetaMessageParam;
    const messages: Message[] = [];
    return {
        say: (text) => void messages.push({ role: 'user', content: text }),
        answer: (results) =>
            void messages.push({
                role: 'user',
                content: results.map(({ id, ok, text }) => ({ type: 'tool_result' as const, tool_use_id: id, content: text, is_error: !ok })),
            }),
        async next(signal, onText) {
            const stream = client.beta.messages.stream(
                {
                    model: account.model,
                    max_tokens: MOST_TOKENS,
                    // A person is in the middle of something: quick over thorough.
                    output_config: { effort: 'low' },
                    cache_control: { type: 'ephemeral' },
                    system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
                    tools: tools.map((tool) => ({ name: tool.name, description: tool.description, input_schema: tool.parameters, eager_input_streaming: true })),
                    messages,
                    betas: ['server-side-fallback-2026-07-01'],
                    fallbacks: 'default',
                },
                { signal },
            );
            stream.on('text', onText);
            let message: AnthropicClient.Beta.BetaMessage;
            try {
                message = await stream.finalMessage();
            } catch (error) {
                if (signal.aborted) throw error;
                if (error instanceof Anthropic.APIConnectionError) throw new TalkError('No connection to Claude.');
                if (error instanceof Anthropic.APIError) throw whyNot(error.status, error.message);
                throw new TalkError('What Claude wrote broke off. Try again.');
            }
            messages.push({ role: 'assistant', content: message.content });
            const text = message.content.map((block) => (block.type === 'text' ? block.text : '')).join('');
            if (message.stop_reason === 'refusal') throw new TalkError('Claude did not want to do this.');
            if (message.stop_reason === 'max_tokens') throw new TalkError('That was too much at once. Ask for less.');
            // A call is only whole, and only meant, when the turn ended for it.
            const calls = message.stop_reason !== 'tool_use' ? [] : message.content.flatMap((block) => (block.type === 'tool_use' ? [{ id: block.id, name: block.name, args: objectOf(block.input) }] : []));
            return { text, calls };
        },
    };
}

const objectOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);

function parsed(text: string): Record<string, unknown> | null {
    try {
        return objectOf(JSON.parse(text || '{}'));
    } catch {
        return null;
    }
}

// ---- the Responses API ----------------------------------------------------------------

const ADDRESSES = { openrouter: 'https://openrouter.ai/api/v1', openai: 'https://api.openai.com/v1', chatgpt: 'https://api.openai.com/v1' };

/** What of an output item is read here; the whole of it goes back untouched. */
interface Item {
    type: string;
    name?: string;
    call_id?: string;
    arguments?: string;
    content?: Array<{ type: string; text?: string }>;
}

interface Failure {
    message?: string;
    code?: string;
}

interface StreamEvent {
    type: string;
    delta?: string;
    message?: string;
    code?: string;
    error?: Failure;
    item?: Item;
    response?: { output?: Item[]; error?: Failure | null; incomplete_details?: { reason?: string } | null };
}

function responses(account: Account, system: string, tools: readonly AskTool[]): Conversation {
    const url = account.service === 'own' ? account.url! : ADDRESSES[account.service as keyof typeof ADDRESSES];
    const plan = account.service === 'chatgpt';
    const why = (status: number | undefined, error: Failure | null | undefined) => (plan ? whyNotThePlan(status, error?.code) : whyNot(status, error?.message ?? ''));
    const functions = tools.map((tool) => ({ type: 'function', name: tool.name, description: tool.description, parameters: tool.parameters, strict: false }));
    const input: unknown[] = [];
    const session = crypto.randomUUID();
    const body = {
        model: account.model,
        instructions: system,
        // A plan takes tools only in a group, and no limit on the length.
        ...(plan
            ? { tools: [{ type: 'namespace', name: 'openjammer', description: 'What can be done in the open patch.', tools: functions }] }
            : { tools: functions, max_output_tokens: MOST_TOKENS }),
        stream: true,
        // Nothing is kept at the service: the reasoning travels with us instead.
        store: false,
        ...(account.service === 'own' ? {} : { reasoning: { effort: 'low' }, include: ['reasoning.encrypted_content'] }),
        ...(account.service === 'openrouter' ? { session_id: session, cache_control: { type: 'ephemeral' } } : {}),
    };
    return {
        say: (text) => void input.push({ role: 'user', content: text }),
        answer: (results) => {
            for (const { id, ok, text } of results) input.push({ type: 'function_call_output', call_id: id, output: ok ? text : `Failed: ${text}` });
        },
        async next(signal, onText) {
            const key = plan
                ? await chatGptToken().catch((error: unknown) => {
                      throw new TalkError(String(error));
                  })
                : account.key;
            if (plan && !key) throw whyNotThePlan(401, undefined);
            const answer = await fetch(`${url}/responses`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    ...(key ? { Authorization: `Bearer ${key}` } : {}),
                    ...(account.service === 'openrouter' ? { 'X-Title': 'Openjammer' } : {}),
                },
                body: JSON.stringify({ ...body, input }),
                signal,
            }).catch((error: unknown) => {
                throw signal.aborted ? error : new TalkError('No connection to the service.');
            });
            if (!answer.ok || !answer.body) {
                const said = (await answer.json().catch(() => null)) as { error?: Failure } | null;
                throw why(answer.status, said?.error);
            }
            const items: Item[] = [];
            let whole: Item[] | undefined;
            for await (const event of eventsOf(answer.body)) {
                if (event.type === 'response.output_text.delta') onText(event.delta ?? '');
                else if (event.type === 'response.output_item.done' && event.item) items.push(event.item);
                else if (event.type === 'response.completed') whole = event.response?.output ?? [];
                else if (event.type === 'response.incomplete') throw new TalkError('That was too much at once. Ask for less.');
                else if (event.type === 'response.failed') throw why(undefined, event.response?.error);
                else if (event.type === 'error') throw why(undefined, event.error ?? event);
            }
            if (!whole) throw new TalkError('The answer broke off. Try again.');
            const output = whole.length ? whole : items;
            input.push(...output);
            return {
                text: output.flatMap((item) => (item.type === 'message' ? (item.content ?? []) : [])).map((part) => (part.type === 'output_text' ? (part.text ?? '') : '')).join(''),
                calls: output.flatMap((item) => (item.type === 'function_call' ? [{ id: item.call_id ?? '', name: item.name ?? '', args: parsed(item.arguments ?? '') }] : [])),
            };
        },
    };
}

/** The events of a server-sent stream, each `data:` line read as JSON. */
async function* eventsOf(body: ReadableStream<Uint8Array>): AsyncGenerator<StreamEvent> {
    const reader = body.pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>).getReader();
    let kept = '';
    try {
        for (;;) {
            const { value, done } = await reader.read();
            kept += value ?? '';
            const lines = kept.split('\n');
            kept = done ? '' : lines.pop()!;
            for (const line of lines) {
                const data = line.startsWith('data:') ? line.slice(5).trim() : '';
                if (!data.startsWith('{')) continue;
                try {
                    yield JSON.parse(data) as StreamEvent;
                } catch {
                    // A line that is no event says nothing.
                }
            }
            if (done) return;
        }
    } finally {
        void reader.cancel().catch(() => {});
    }
}
