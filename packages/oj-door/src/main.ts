#!/usr/bin/env node
/**
 * The program an agent starts to reach Openjammer: MCP over its standard
 * input and output, and a door on this computer that Openjammer's pages
 * connect to. It ends with the agent.
 */

import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { version } from '../package.json';
import { doorKey } from './key';
import { openInBrowser, pageUrl } from './openPage';
import { Pages } from './pages';
import { doorServer } from './server';

let met: (name: string) => void = () => {};
const name = new Promise<string>((resolve) => (met = resolve));
const pages = new Pages(name, doorKey(), pageUrl(0).origin);
await pages.listen();
// Standard output is the agent's.
if (!pages.port) console.error('[openjammer] every port of the door is taken by another agent.');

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
