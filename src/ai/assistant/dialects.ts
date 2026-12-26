/**
 * How each of the three speaks: what a line it writes means, and the lines it
 * is told things by. Nothing here starts or waits for anything.
 *
 * Claude Code: `stream-json`, https://code.claude.com/docs/en/headless
 * Codex: `codex app-server`, https://developers.openai.com/codex/app-server
 * Pi: `--mode rpc`, https://pi.dev/docs/rpc
 */

import type { AskTool } from '../ask/toolbox';
import type { Line, Program } from './shell';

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
    begin: (instructions: string, tools: readonly AskTool[], model: string) => Line[];
    /** Ask it, with what was said as a sound where it has ears. */
    ask: (words: string, sound?: string) => Line[];
    hear: (line: Line) => Meant[];
    /** What had to wait for a line it has written since. */
    later?: () => Line[];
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
    const turn = (input: Line[]) => request('turn/start', { threadId: thread, input, effort: 'low' });
    let begun = -1;
    return {
        begin: (instructions, tools, model) => {
            const start = request('thread/start', {
                ...(model ? { model } : {}),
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

export const DIALECTS: Readonly<Record<Program, () => Dialect>> = { claude, codex, pi };
