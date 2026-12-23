import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * An agent the person already uses works in this page (`packages/oj-door`,
 * `src/ai/door.ts`): the program it downloads from the site is started as
 * Claude Desktop starts it, opens the page, and waits for the person's yes.
 * What it then builds is on the canvas, and one Ctrl+Z takes it away.
 */

const PUBLIC = join(import.meta.dirname, '..', 'public');
test.skip(!existsSync(join(PUBLIC, 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');
test.skip(process.platform === 'win32', 'the stand-in for the browser opener is a shell script');

// Every page that looks for agents finds the doors of both tests, as it should: one test at a time.
test.describe.configure({ mode: 'serial' });

type Door = typeof import('../src/ai/door');
type Bridged = Window & { __openjammerE2E: { door(): Promise<Door> } };

const doorState = (page: Page) => page.evaluate(async () => (await (window as unknown as Bridged).__openjammerE2E.door()).useDoor.getState());
const startDoor = (page: Page) => page.evaluate(async () => (await (window as unknown as Bridged).__openjammerE2E.door()).startDoor());
const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);

let dir: string;
let client: Client | undefined;

test.beforeEach(async ({ baseURL }) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-agent-'));
    execFileSync('tar', ['-xzf', join(PUBLIC, 'agent', 'openjammer-agent.tgz'), '-C', dir]);
    // Instead of a browser: it notes the address it is given.
    for (const opener of ['xdg-open', 'open']) {
        writeFileSync(join(dir, opener), `#!/bin/sh\nprintf %s "$1" > "${join(dir, 'opened')}"\n`);
        chmodSync(join(dir, opener), 0o755);
    }
    client = new Client({ name: 'claude-ai', version: '1' });
    await client.connect(
        new StdioClientTransport({
            command: process.execPath,
            args: [join(dir, 'package', 'openjammer-agent.mjs')],
            env: { PATH: `${dir}${delimiter}${process.env.PATH}`, OPENJAMMER_URL: `${baseURL}/?core=web`, HOME: dir },
        }),
    );
});
test.afterEach(async () => {
    await client?.close();
    rmSync(dir, { recursive: true, force: true });
});

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string }> {
    const answer = await client!.callTool({ name, arguments: args });
    const [first] = answer.content as { type: string; text: string }[];
    return { ok: !answer.isError, text: first?.text ?? '' };
}

test('an outside agent opens the page, is let in, builds a sound, and the person takes it back', async ({ page }) => {
    expect(await call('look', { what: 'patch' })).toMatchObject({ ok: false, text: expect.stringContaining('`open`') as string });

    const opened = call('open');
    await expect.poll(() => existsSync(join(dir, 'opened')) && readFileSync(join(dir, 'opened'), 'utf8')).toMatch(/\/\?core=web#agent=4780\d$/);
    await page.goto(readFileSync(join(dir, 'opened'), 'utf8'));
    await expect(node(page, 'osc')).toBeVisible({ timeout: 30_000 });
    await startDoor(page);
    await expect.poll(() => doorState(page)).toMatchObject({ state: 'asking', asking: { name: 'Claude' }, agents: [] });
    expect(new URL(page.url()).hash).toBe('');

    await page.evaluate(async () => (await (window as unknown as Bridged).__openjammerE2E.door()).letIn(false));
    expect((await opened).ok).toBe(true);
    expect((await doorState(page)).agents).toHaveLength(1);

    const built = await call('edit', { lines: 'node agentosc audio.saw freq=110\nnode agentamp audio.gain\nwire agentosc.audio -> agentamp.audio\nwire agentamp.audio -> out.audio' });
    expect(built.text).toContain('Done.');
    expect(built.ok).toBe(true);
    await expect(node(page, 'agentosc')).toBeVisible();
    await expect(node(page, 'agentamp')).toBeVisible();
    expect((await call('look', { what: 'patch' })).text).toContain('wire agentosc.audio -> agentamp.audio');

    await page.locator('body').click({ position: { x: 700, y: 700 } });
    await page.keyboard.press('Control+z');
    await expect(node(page, 'agentosc')).toHaveCount(0);
    await expect(node(page, 'agentamp')).toHaveCount(0);
    expect((await call('look', { what: 'patch' })).text).not.toContain('agentosc');

    // The yes holds for this tab: a reload does not ask again.
    await page.reload();
    await expect(node(page, 'osc')).toBeVisible({ timeout: 30_000 });
    await startDoor(page);
    await expect.poll(() => doorState(page)).toMatchObject({ state: 'open', asking: null });
    await expect.poll(async () => (await call('look', { what: 'patch' })).ok).toBe(true);
});

test('a page that is open already takes the agent over from the one it opened', async ({ page, context }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'osc')).toBeVisible({ timeout: 30_000 });
    await startDoor(page);
    const opened = call('open');
    await expect.poll(() => existsSync(join(dir, 'opened')) && readFileSync(join(dir, 'opened'), 'utf8')).toMatch(/#agent=4780\d$/);
    // Opened with nothing to go back to, as the computer opens an address: such a page may close itself.
    const [second] = await Promise.all([context.waitForEvent('page'), page.evaluate((url) => void window.open(url), readFileSync(join(dir, 'opened'), 'utf8'))]);
    await second.waitForFunction(() => '__openjammerE2E' in window);
    const closed = second.waitForEvent('close');
    // It may close before it answers.
    await startDoor(second).catch(() => {});
    await closed;
    await expect.poll(() => doorState(page)).toMatchObject({ state: 'asking', asking: { name: 'Claude' } });
    await page.evaluate(async () => (await (window as unknown as Bridged).__openjammerE2E.door()).letIn(false));
    expect((await opened).ok).toBe(true);
});
