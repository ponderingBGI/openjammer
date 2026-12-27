/**
 * The same tools from a command line: `openjammer-agent look patch`. For an
 * agent that has a terminal and no MCP, for a script, and for a person. Each
 * command knocks at the page like an agent does, and says its answer.
 */

import { ASK_TOOLS, type AskTool } from '../../../src/ai/ask/toolbox';
import type { Pages } from './pages';

type Property = { type?: string; enum?: readonly string[] };
const propertiesOf = (tool: AskTool) => Object.entries((tool.parameters as { properties: Record<string, Property> }).properties);

export interface GlobalFlags {
    patch?: string;
    ojBin?: string;
    kindsDirs: string[];
    sampleDirs: string[];
    words: string[];
}

/** Extract leading `--patch`, `--oj`, `--kinds`, and `--samples` flags before the tool name. */
export function parseGlobalFlags(argv: readonly string[]): GlobalFlags | string {
    let patch: string | undefined;
    let ojBin: string | undefined;
    const kindsDirs: string[] = [];
    const sampleDirs: string[] = [];
    let i = 0;
    while (i < argv.length) {
        const arg = argv[i]!;
        if (arg === '--patch' || arg === '-p') {
            if (!argv[i + 1]) return '--patch needs a path to a .oj file.';
            patch = argv[i + 1];
            i += 2;
        } else if (arg.startsWith('--patch=')) {
            patch = arg.slice('--patch='.length);
            i += 1;
        } else if (arg === '--oj') {
            if (!argv[i + 1]) return '--oj needs a path to the oj binary.';
            ojBin = argv[i + 1];
            i += 2;
        } else if (arg.startsWith('--oj=')) {
            ojBin = arg.slice('--oj='.length);
            i += 1;
        } else if (arg === '--kinds') {
            if (!argv[i + 1]) return '--kinds needs a directory path.';
            kindsDirs.push(argv[i + 1]!);
            i += 2;
        } else if (arg.startsWith('--kinds=')) {
            kindsDirs.push(arg.slice('--kinds='.length));
            i += 1;
        } else if (arg === '--samples') {
            if (!argv[i + 1]) return '--samples needs a directory path.';
            sampleDirs.push(argv[i + 1]!);
            i += 2;
        } else if (arg.startsWith('--samples=')) {
            sampleDirs.push(arg.slice('--samples='.length));
            i += 1;
        } else {
            break;
        }
    }
    const envSamples = (process.env.OPENJAMMER_SAMPLES ?? '')
        .split(process.platform === 'win32' ? ';' : ':')
        .map((s) => s.trim())
        .filter(Boolean);
    for (const dir of envSamples) {
        if (!sampleDirs.includes(dir)) sampleDirs.push(dir);
    }
    return {
        patch: patch || process.env.OPENJAMMER_PATCH || undefined,
        ojBin,
        kindsDirs,
        sampleDirs,
        words: argv.slice(i),
    };
}

/** What is said when nothing, or nothing known, is asked for. */
export function usage(): string {
    const lines = ASK_TOOLS.map((tool) => `  ${tool.name} ${propertiesOf(tool).map(([name, { enum: words }]) => `[${words ? words.join('|') : name}]`).join(' ')}`.trimEnd());
    return [
        'openjammer-agent [--patch <song.oj>] [--oj <path>] <tool> [values in this order, or name=value]',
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
        'Headless / cloud mode (no browser or sound card needed):',
        '  openjammer-agent --patch song.oj edit - < song.txt',
        '  openjammer-agent --patch song.oj listen',
        '  openjammer-agent --patch song.oj export_song format=wav bits=24',
        '  openjammer-agent --patch song.oj                 (speaks MCP headlessly)',
        '',
        'Without --patch, Openjammer has to be open in a browser/desktop window, and asks the person once whether to let it in. Without a tool it speaks MCP.',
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
