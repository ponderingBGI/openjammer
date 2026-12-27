#!/usr/bin/env node
/**
 * The program an agent starts to reach Openjammer: MCP over its standard
 * input and output, and a door on this computer that Openjammer's pages
 * connect to. It ends with the agent. With words after it, it is one command
 * instead (`cli.ts`). With `--patch <song.oj>` (or `OPENJAMMER_PATCH`), it
 * drives a headless `oj serve` engine directly with no browser or sound card.
 */

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { version } from '../package.json';
import { parseGlobalFlags, runCommand } from './cli';
import { doorKey } from './key';
import { openInBrowser, pageUrl } from './openPage';
import { Pages } from './pages';
import { doorServer } from './server';

const parsed = parseGlobalFlags(process.argv.slice(2));
if (typeof parsed === 'string') {
    await new Promise((resolve) => process.stderr.write(`${parsed}\n`, resolve));
    process.exit(1);
}

const { patch, ojBin, kindsDirs, sampleDirs, words } = parsed;

const readPiped = async () => {
    const parts: Buffer[] = [];
    for await (const part of process.stdin) parts.push(part as Buffer);
    return Buffer.concat(parts).toString('utf8');
};

if (patch) {
    const { HeadlessPages } = await import('./headless');
    const headless = new HeadlessPages(patch, { ojBin, kindsDirs, sampleDirs });

    if (words.length) {
        const { ok, text } = await runCommand(words, headless, readPiped);
        await headless.close();
        await new Promise((resolve) => (ok ? process.stdout : process.stderr).write(`${text}\n`, resolve));
        process.exit(ok ? 0 : 1);
    }

    serveStdio(() =>
        doorServer({
            version,
            pages: headless,
            met: () => {},
            headless: true,
            openPage: async () => ({ opened: true, url: headless.patchPath }),
        }),
    );

    const shutdown = async () => {
        await headless.close();
        process.exit(0);
    };
    process.stdin.once('close', () => void shutdown());
    process.once('SIGINT', () => void shutdown());
    process.once('SIGTERM', () => void shutdown());
} else {
    let met: (name: string) => void = () => {};
    const name = new Promise<string>((resolve) => (met = resolve));
    const pages = new Pages(name, doorKey(), pageUrl(0).origin);
    await pages.listen();
    // Standard output is the agent's.
    if (!pages.port) console.error('[openjammer] every port of the door is taken by another agent.');

    if (words.length) {
        met(process.env.OPENJAMMER_AGENT || 'The command line');
        const { ok, text } = await runCommand(words, pages, readPiped);
        pages.close();
        await new Promise((resolve) => (ok ? process.stdout : process.stderr).write(`${text}\n`, resolve));
        process.exit(ok ? 0 : 1);
    }

    serveStdio(() =>
        doorServer({
            version,
            pages,
            met,
            openPage: async () => {
                const url = pageUrl(pages.port);
                return { opened: await openInBrowser(url), url: url.href };
            },
        }),
    );

    process.stdin.once('close', () => {
        pages.close();
        process.exit(0);
    });
}
