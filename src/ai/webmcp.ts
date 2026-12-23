/**
 * The same tools for an agent that lives in the browser itself (WebMCP): the
 * page registers them where the browser has the interface, and the browser
 * asks the person for its agent. Elsewhere this does nothing.
 */

import { isDesktopCore } from '../core/coreSwitch';
import { loadAskWork } from './ask/loadWork';
import { runForAgent } from './door';

interface ModelContext {
    registerTool(tool: {
        name: string;
        description: string;
        inputSchema: object;
        annotations?: { readOnlyHint?: boolean };
        execute(args: unknown): Promise<string>;
    }): Promise<void> | void;
}

/** Called once, when the page is up. */
export async function registerWebMcp(): Promise<void> {
    // Browsers before the interface moved to the document have it on the navigator.
    const context = (document as { modelContext?: ModelContext }).modelContext ?? (navigator as { modelContext?: ModelContext }).modelContext;
    if (typeof context?.registerTool !== 'function') return;
    const { ASK_TOOLS } = await loadAskWork();
    let last: Promise<unknown> = Promise.resolve();
    for (const tool of ASK_TOOLS) {
        if (tool.desktop && !isDesktopCore(window.location)) continue;
        try {
            await context.registerTool({
                name: tool.name,
                description: tool.description,
                inputSchema: tool.parameters,
                annotations: { readOnlyHint: !!tool.reads },
                execute(args) {
                    const answer = last.then(() => runForAgent('Browser', tool.name, args ?? {}));
                    last = answer;
                    return answer.then(({ text }) => text);
                },
            });
        } catch (error) {
            console.warn(`[webmcp] the browser did not take ${tool.name}:`, error);
        }
    }
}
