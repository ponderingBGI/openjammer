/** Opens an address in the person's own browser. No shell reads the address. */

import { spawn } from 'node:child_process';

/** The page an agent's door at `port` opens. `OPENJAMMER_URL` is for a page other than the site: a development server, a preview. */
export function pageUrl(port: number, base = process.env.OPENJAMMER_URL || 'https://openjammer.app/'): URL {
    const url = new URL(base);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`OPENJAMMER_URL is not a web address: ${base}`);
    url.hash = `agent=${port}`;
    return url;
}

/** Whether the computer took the address. */
export function openInBrowser(url: URL, platform: NodeJS.Platform = process.platform): Promise<boolean> {
    const [command, ...args] = platform === 'darwin' ? ['open'] : platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler'] : ['xdg-open'];
    return new Promise((resolve) => {
        const opener = spawn(command!, [...args, url.href], { stdio: 'ignore', detached: true });
        opener.once('error', () => resolve(false));
        opener.once('exit', (code) => resolve(code === 0));
        // Some openers stay as long as the browser does.
        setTimeout(() => resolve(true), 3_000).unref();
        opener.unref();
    });
}
