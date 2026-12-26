/**
 * The same tools from a command line: `openjammer-agent look patch`. For an
 * agent that has a terminal and no MCP, for a script, and for a person. Each
 * command knocks at the page like an agent does, and says its answer.
 */

import { ASK_TOOLS, type AskTool } from '../../../src/ai/ask/toolbox';
import type { Pages } from './pages';

type Property = { type?: string; enum?: readonly string[] };
const propertiesOf = (tool: AskTool) => Object.entries((tool.parameters as { properties: Record<string, Property> }).properties);

/** What is said when nothing, or nothing known, is asked for. */
export function usage(): string {
    const lines = ASK_TOOLS.map((tool) => `  ${tool.name} ${propertiesOf(tool).map(([name, { enum: words }]) => `[${words ? words.join('|') : name}]`).join(' ')}`.trimEnd());
    return [
        'openjammer-agent <tool> [values in this order, or name=value]',
        '',
        ...lines,
        '',
        '  help <tool>   what it does, and how',
        '',
        'For example:',
        '  openjammer-agent look patch',
        "  openjammer-agent edit 'track lead -> synth' 'notes lead 1 C4 E4 G4:2'",
        '  openjammer-agent edit - < verse.txt',
        '  openjammer-agent listen Chorus only=lead',
        '',
        'Openjammer has to be open, and asks the person once whether to let it in. Without a tool it speaks MCP.',
    ].join('\n');
}

/** The arguments of a call out of the words of a command, or why they are none. `piped` is what `-` stands for. */
export function argumentsOf(tool: AskTool, words: readonly string[], piped = ''): Record<string, unknown> | string {
    const properties = propertiesOf(tool);
    if (words.length === 1 && words[0]!.startsWith('{')) {
        try {
            return JSON.parse(words[0]!) as Record<string, unknown>;
        } catch {
            return 'That is not whole JSON.';
        }
    }
    const [first] = properties[0] ?? [];
    // Lines of music have an = of their own.
    if (first === 'lines') return { lines: words.map((word) => (word === '-' ? piped : word)).join('\n') };
    const found: Record<string, unknown> = {};
    const left = properties.map(([name]) => name);
    for (const word of words) {
        const [, named, said] = /^([a-zA-Z]+)=([^]*)$/.exec(word) ?? [];
        const known = named !== undefined && properties.some(([name]) => name === named);
        const name = known ? named : left[0];
        if (name === undefined) return `${word} is one too many: ${tool.name} takes ${properties.map(([name]) => name).join(', ') || 'nothing'}.`;
        left.splice(left.indexOf(name), left.includes(name) ? 1 : 0);
        const text = known ? said! : word;
        const type = properties.find(([one]) => one === name)![1].type;
        const value = type === 'number' ? Number(text) : type === 'boolean' ? !/^(false|off|0)$/.test(text) : type === 'object' || type === 'array' ? parsed(text) : text === '-' ? piped : text;
        if (value === undefined || Number.isNaN(value)) return `${name} is ${type === 'number' ? 'a number' : 'JSON'}, not ${text}.`;
        found[name] = value;
    }
    return found;
}

function parsed(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

/** Carry one command out. What it answers with is for standard output, or, where it failed, for the other. */
export async function runCommand(words: readonly string[], pages: Pick<Pages, 'call' | 'letIn' | 'isIn'>, piped: () => Promise<string>, waits = 50_000): Promise<{ ok: boolean; text: string }> {
    const [name, ...rest] = words;
    if (name === 'help' || name === '--help' || name === '-h') {
        const about = ASK_TOOLS.find((tool) => tool.name === rest[0]);
        return { ok: true, text: about ? `${about.name}: ${about.description}` : usage() };
    }
    const tool = ASK_TOOLS.find((one) => one.name === name);
    if (!tool) return { ok: false, text: `There is no tool ${name}.\n\n${usage()}` };
    const args = argumentsOf(tool, rest, rest.includes('-') ? await piped() : '');
    if (typeof args === 'string') return { ok: false, text: args };
    // The page looks for a new door every other second.
    const not = pages.isIn ? null : await pages.letIn(undefined, waits);
    return not ?? pages.call(tool.name, args);
}
