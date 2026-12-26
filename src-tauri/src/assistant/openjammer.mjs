/**
 * Openjammer's tools for Pi (https://pi.dev), given to it with `--extension`
 * when Openjammer starts it. Each use of one is asked of the app that started
 * it. With a folder of the person's to work in, Pi asks before it acts, which
 * it does not by itself.
 */
import { readFileSync } from 'node:fs';

const { OPENJAMMER_TOOLS, OPENJAMMER_TOOLS_URL, OPENJAMMER_TOOLS_KEY, OPENJAMMER_ASKS } = process.env;
/** What only looks. */
const LOOKS = new Set(['read', 'grep', 'find', 'ls']);

export default function openjammer(pi) {
    const tools = JSON.parse(readFileSync(OPENJAMMER_TOOLS, 'utf8'));
    const ours = new Set(tools.map(({ name }) => name));
    // What Pi has under the same name (`edit`) stays what it is.
    const named = (name) => `openjammer_${name}`;
    for (const { name, description, parameters } of tools) {
        pi.registerTool({
            name: named(name),
            label: name,
            description,
            parameters,
            async execute(_id, args, signal) {
                const answer = await fetch(OPENJAMMER_TOOLS_URL, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${OPENJAMMER_TOOLS_KEY}` },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
                    signal,
                });
                const { result, error } = await answer.json();
                if (error || result.isError) throw new Error(error?.message ?? result.content[0].text);
                return { content: result.content, details: {} };
            },
        });
    }
    if (OPENJAMMER_ASKS !== '1') return;
    pi.on('tool_call', async ({ toolName, input }, ctx) => {
        if (LOOKS.has(toolName) || [...ours].some((name) => named(name) === toolName)) return undefined;
        const yes = await ctx.ui.confirm(toolName, input.command ?? input.path ?? JSON.stringify(input));
        return yes ? undefined : { block: true, reason: 'The person said no.' };
    });
}
