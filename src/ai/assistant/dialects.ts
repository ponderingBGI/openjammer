/**
 * How each of them speaks: what a line it writes means, and the lines it
 * is told things by. Nothing here starts or waits for anything.
 *
 * Claude Code: `stream-json`, https://code.claude.com/docs/en/headless
 * Codex: `codex app-server`, https://developers.openai.com/codex/app-server
 * Pi: `--mode rpc`, https://pi.dev/docs/rpc
 * Antigravity: `agy acp`, https://agentclientprotocol.com
 */

import type { AskTool } from '../ask/toolbox';
import type { Line, Mind, Program } from './shell';

export type Meant =
    /** More of what it says. */
    | { text: string }
    /** What it says begins anew. */
    | { anew: true }
    /** It uses a tool of ours; `answer` is the line that answers it. */
    | { tool: string; args: Record<string, unknown> | null; answer: (ok: boolean, text: string) => Line }
    /** It asks before it does something. */
    | { may: string; answer: (yes: boolean) => Line }
    /** It is done, with its last words where it repeats them. */
    | { done: string | undefined }
    | { failed: string };

export interface Dialect {
    /** What it is told once, before anything is asked. */
    begin: (instructions: string, tools: readonly AskTool[], mind: Mind) => Line[];
    /** Ask it, with what was said as a sound where it has ears. */
    ask: (words: string, sound?: string) => Line[];
    /** How it gets a sound in the middle of its work, where it takes one. None passes on what a tool gives, so it comes as something they say. */
    ears?: {
        /** Told with the answer of the tool, before anything else, since an agent may read no more of it. */
        told: string;
        give: (words: string, sound: string) => Line[];
    };
    hear: (line: Line) => Meant[];
    /** What had to wait for a line it has written since. */
    later?: () => Line[];
    /** The number of the thread a call is held in, once it has one. */
    thread?: () => string | undefined;
    /** It thinks so long from the next ask on, without a new start. */
    think?: (level: string) => void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- each is another program's, read word by word
type Any = Record<string, any>;

const claude = (): Dialect => ({
    begin: () => [],
    ask: (words) => [{ type: 'user', message: { role: 'user', content: words } }],
    hear: (line) => {
        const { type, event, parent_tool_use_id: helper, is_error: wrong, subtype, result, errors } = line as Any;
        // What a helper it started says is not said to the person.
        if (helper) return [];
        if (type === 'stream_event') {
            if (event?.type === 'message_start') return [{ anew: true }];
            return event?.delta?.type === 'text_delta' ? [{ text: String(event.delta.text) }] : [];
        }
        if (type !== 'result') return [];
        return [wrong || subtype !== 'success' ? { failed: String(result ?? errors?.[0] ?? '') } : { done: String(result ?? '') }];
    },
});

function codex(): Dialect {
    let count = 0;
    let thread: string | undefined;
    /** Asked before it had a thread. */
    let waiting: Line[] = [];
    let later: Line[] = [];
    const request = (method: string, params: Line): Line => ({ id: ++count, method, params });
    let effort = 'low';
    const turn = (input: Line[]) => request('turn/start', { threadId: thread, input, effort });
    let begun = -1;
    return {
        // It takes it into the turn it is in.
        ears: {
            told: 'You hear this yourself: the sound comes to you as the next message.',
            give: (words, sound) => [turn([{ type: 'text', text: words, text_elements: [] }, { type: 'audio', url: sound }])],
        },
        begin: (instructions, tools, { model, level }) => {
            effort = level || effort;
            const start = request('thread/start', {
                ...(model ? { model } : {}),
                // What is said in a call starts turns that name none.
                config: { model_reasoning_effort: effort },
                developerInstructions: instructions,
                dynamicTools: tools.map(({ name, description, parameters }) => ({ type: 'function', name, description, inputSchema: parameters })),
            });
            begun = start.id as number;
            return [request('initialize', { clientInfo: { name: 'openjammer', title: 'Openjammer', version: '1' }, capabilities: { experimentalApi: true, requestAttestation: false } }), { method: 'initialized' }, start];
        },
        ask: (words, sound) => {
            const input: Line[] = [{ type: 'text', text: words, text_elements: [] }, ...(sound ? [{ type: 'audio', url: sound }] : [])];
            if (thread) return [turn(input)];
            waiting = input;
            return [];
        },
        hear: (line) => {
            const { id, method, params, result, error } = line as Any;
            if (method === undefined) {
                if (error) return [{ failed: String(error.message ?? '') }];
                if (id !== begun) return [];
                thread = result?.thread?.id as string;
                if (waiting.length) later.push(turn(waiting));
                waiting = [];
                return [];
            }
            switch (method) {
                case 'item/agentMessage/delta':
                    return [{ text: String(params.delta) }];
                case 'item/started':
                    return params.item?.type === 'agentMessage' ? [{ anew: true }] : [];
                case 'item/tool/call':
                    return [{ tool: String(params.tool), args: params.arguments ?? null, answer: (success: boolean, text: string) => ({ id, result: { success, contentItems: [{ type: 'inputText', text }] } }) }];
                case 'item/commandExecution/requestApproval':
                case 'item/fileChange/requestApproval':
                    return [{ may: String(params.command ?? params.reason ?? 'change files'), answer: (yes: boolean) => ({ id, result: { decision: yes ? 'accept' : 'decline' } }) }];
                case 'turn/completed':
                    return [params.turn?.status === 'completed' ? { done: undefined } : { failed: String(params.turn?.error?.message ?? '') }];
                default:
                    // Something else it wants of the person: they are not at a terminal.
                    return id === undefined ? [] : [{ may: '', answer: () => ({ id, error: { code: -32601, message: 'Openjammer cannot answer this.' } }) }];
            }
        },
        later: () => {
            const now = later;
            later = [];
            return now;
        },
        thread: () => thread,
        think: (level) => (effort = level || 'low'),
    };
}

function pi(): Dialect {
    let wrong = '';
    return {
        begin: () => [],
        ask: (words) => [{ type: 'prompt', message: words }],
        hear: (line) => {
            const { type, id, method, title, message, assistantMessageEvent: part, success, error } = line as Any;
            switch (type) {
                case 'message_start':
                    return message?.role === 'assistant' ? [{ anew: true }] : [];
                case 'message_update':
                    return part?.type === 'text_delta' ? [{ text: String(part.delta) }] : [];
                case 'message_end':
                    if (message?.role === 'assistant') wrong = message.stopReason === 'error' ? String(message.errorMessage ?? 'Pi did not get an answer.') : '';
                    return [];
                case 'agent_settled':
                    return [wrong ? { failed: wrong } : { done: undefined }];
                case 'response':
                    return success === false ? [{ failed: String(error ?? '') }] : [];
                case 'extension_ui_request':
                    if (method === 'confirm') return [{ may: `${title}: ${message}`, answer: (confirmed: boolean) => ({ type: 'extension_ui_response', id, confirmed }) }];
                    return ['select', 'input', 'editor'].includes(String(method)) ? [{ may: '', answer: () => ({ type: 'extension_ui_response', id, cancelled: true }) }] : [];
                default:
                    return [];
            }
        },
    };
}

function agy(): Dialect {
    let count = 0;
    let session: string | undefined;
    let chosen = '';
    let waiting: Line[] = [];
    let later: Line[] = [];
    const begun: Record<number, 'met' | 'session' | 'model'> = {};
    let turn = -1;
    /** It says something new after it did something. */
    let did = false;
    let refused = false;
    let spoke = false;
    /** What it is to hear once this turn is over. */
    let hearing: Line[] = [];
    const audio = (sound: string): Line => ({ type: 'audio', mimeType: 'audio/wav', data: sound.slice(sound.indexOf(',') + 1) });
    const request = (method: string, params: Line): Line & { id: number } => ({ jsonrpc: '2.0', id: ++count, method, params });
    const prompt = (parts: Line[]) => {
        const line = request('session/prompt', { sessionId: session, prompt: parts });
        turn = line.id;
        did = refused = spoke = false;
        return line;
    };
    const first = (what: 'met' | 'session' | 'model', line: Line & { id: number }) => ((begun[line.id] = what), line);
    return {
        // Said into a turn it would come after its last words: so the turn ends first, and what it is at goes on in the next.
        ears: {
            told: 'You hear this yourself: the sound comes to you as the next message, once you end your turn. End it now, without a word, and go on when you have heard it.',
            give: (words, sound) => {
                hearing.push({ type: 'text', text: words }, audio(sound));
                return [];
            },
        },
        begin: (_, __, { model, level }) => {
            // It has a model of its own for each.
            chosen = level ? `${model}-${level}` : model;
            return [first('met', request('initialize', {}))];
        },
        ask: (words, sound) => {
            const parts: Line[] = [{ type: 'text', text: words }, ...(sound ? [audio(sound)] : [])];
            if (session) return [prompt(parts)];
            waiting = parts;
            return [];
        },
        hear: (line) => {
            const { id, method, params, result, error } = line as Any;
            if (method === undefined) {
                if (error) return [{ failed: String(error.message ?? '') }];
                if (id === turn) {
                    const heard = hearing;
                    hearing = [];
                    if (result?.stopReason !== 'end_turn') return [{ failed: '' }];
                    if (heard.length) {
                        later.push(prompt(heard));
                        return [{ anew: true }];
                    }
                    // It ends without a word when it was told no.
                    return [{ done: refused && !spoke ? 'I left it, as you said no.' : undefined }];
                }
                if (begun[id as number] === 'met') later.push(first('session', request('session/new', {})));
                if (begun[id as number] === 'session') {
                    session = result?.sessionId as string;
                    if (chosen) later.push(first('model', request('session/set_model', { sessionId: session, modelId: chosen })));
                    if (waiting.length) later.push(prompt(waiting));
                }
                return [];
            }
            if (method === 'session/request_permission') {
                const { toolCall, options } = params;
                return [{
                    may: `${toolCall?.name ?? ''}: ${toolCall?.rawInput?.CommandLine ?? toolCall?.rawInput?.Path ?? toolCall?.title ?? ''}`,
                    answer: (yes: boolean) => {
                        refused ||= !yes;
                        const optionId = (options as Any[]).find(({ kind }) => kind === (yes ? 'allow_once' : 'reject_once'))?.optionId as string | undefined;
                        return { jsonrpc: '2.0', id, result: { outcome: optionId ? { outcome: 'selected', optionId } : { outcome: 'cancelled' } } };
                    },
                }];
            }
            const update = params?.update;
            if (update?.sessionUpdate === 'tool_call') did = true;
            if (update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text') {
                const text = { text: String(update.content.text) };
                spoke = true;
                if (!did) return [text];
                did = false;
                return [{ anew: true }, text];
            }
            // Something else it wants: the person is not at its own window.
            return id === undefined ? [] : [{ may: '', answer: () => ({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Openjammer cannot answer this.' } }) }];
        },
        later: () => {
            const now = later;
            later = [];
            return now;
        },
    };
}

export const DIALECTS: Readonly<Record<Program, () => Dialect>> = { claude, codex, pi, agy };
