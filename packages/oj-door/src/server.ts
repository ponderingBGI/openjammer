/**
 * The door as an agent sees it: an MCP server with the tools of the page
 * (`src/ai/ask/toolbox.ts`) and one of its own, `open`.
 */

import { CLIENT_INFO_META_KEY, Server, type CallToolResult, type Tool } from '@modelcontextprotocol/server';
import { ASK_TOOLS, type AskTool } from '../../../src/ai/ask/toolbox';
import type { Answer, Pages } from './pages';

const INSTRUCTIONS = [
    'Openjammer is a canvas for music and media that is open on this person\'s computer: nodes and wires that play while you change them.',
    'They are making something right now. Do what they asked, keep what they have, and do not stop the sound unless they want that.',
    'Call `open` first: it answers at once when you are in already. Look at the patch before you change it (`look`), and do a whole request in one `edit`. Every change shows on their canvas at once and is one step of their undo.',
    'Only what is wired to an `audio.out` is heard.',
    '`look` also says what they have chosen: that is what "this" means. Music goes in the same `edit`: a `track` for an instrument, and `notes` on it. When you wrote some, `listen` to it before you say you are done. `export_song` gives them the finished file, with the loop and the metronome left out.',
].join(' ');

const OPEN: Tool = {
    name: 'open',
    description: 'Begin with this. Opens Openjammer in the person\'s browser if it is not open, and waits until they have let you in.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { title: 'Open Openjammer', readOnlyHint: true, openWorldHint: false },
};

/** What the agents call themselves, where that is not what the person calls them. */
const NAMES = new Map([
    ['claude-ai', 'Claude'],
    ['claude-code', 'Claude Code'],
    ['codex-mcp-client', 'Codex'],
    ['cursor-vscode', 'Cursor'],
]);

/** The agent's name as the person knows it. */
export function agentName(client: { name?: string; title?: string } | undefined): string {
    const name = client?.name ?? '';
    return client?.title || NAMES.get(name) || (name.startsWith('local-agent-mode') ? 'Claude' : name) || 'An agent';
}

function asTool({ name, description, parameters, reads }: AskTool): Tool {
    return { name, description, inputSchema: parameters, annotations: { readOnlyHint: !!reads, destructiveHint: false, openWorldHint: false } } as Tool;
}

export type DoorTarget = Pick<Pages, 'port' | 'isIn' | 'isThere' | 'onTools' | 'letIn' | 'call'>;

interface DoorServerOptions {
    version: string;
    pages: DoorTarget;
    /** The agent has said its name. */
    met: (name: string) => void;
    /** Open Openjammer for the person, so that it finds this door. Answers with the address. */
    openPage: () => Promise<{ opened: boolean; url: string }>;
    /** True when running headless (`--patch <file.oj>`), where no browser is needed. */
    headless?: boolean;
}

export function doorServer({ version, pages, met, openPage, headless = false }: DoorServerOptions): Server {
    const server = new Server({ name: 'openjammer', title: 'Openjammer', version }, { capabilities: { tools: { listChanged: true } }, instructions: INSTRUCTIONS });
    // What works only in the desktop app is listed once that has said it is there.
    let tools: readonly AskTool[] = ASK_TOOLS.filter((tool) => !tool.desktop);
    pages.onTools = (newer) => {
        if (JSON.stringify(newer) === JSON.stringify(tools)) return;
        tools = newer;
        server.sendToolListChanged().catch((error) => console.error('[openjammer]', error));
    };

    // Clients say who they are once, or since the 2026-07-28 protocol with each request.
    server.oninitialized = () => met(agentName(server.getClientVersion()));
    const meet = (envelope: object | undefined) => met(agentName((envelope as Record<string, { name?: string }> | undefined)?.[CLIENT_INFO_META_KEY] ?? server.getClientVersion()));

    server.setRequestHandler('tools/list', (_request, ctx) => {
        meet(ctx.mcpReq.envelope);
        return { tools: [...tools.map(asTool), OPEN] };
    });
    server.setRequestHandler('tools/call', async ({ params }, ctx): Promise<CallToolResult> => {
        meet(ctx.mcpReq.envelope);
        const signal = ctx.mcpReq.signal;
        const answer = params.name === OPEN.name ? await open(signal) : await pages.call(params.name, params.arguments ?? {}, signal);
        return { content: [{ type: 'text', text: answer.text }], isError: !answer.ok };
    });

    async function open(signal: AbortSignal): Promise<Answer> {
        if (headless) return pages.call('open', {}, signal);
        if (pages.isIn) return { ok: true, text: 'Openjammer is open, and you are let in.' };
        if (!pages.port) return { ok: false, text: 'Too many agents are connected to Openjammer on this computer. Ask the person to close one, and to start you again.' };
        if (!pages.isThere) {
            const { opened, url } = await openPage();
            if (!opened) return { ok: false, text: `The browser could not be opened from here. Ask the person to open ${url}` };
        }
        return (await pages.letIn(signal)) ?? { ok: true, text: 'Openjammer is open, and the person let you in.' };
    }
    return server;
}
