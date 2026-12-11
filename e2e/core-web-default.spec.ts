import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { OLD_ENGINE_PAGE } from './journeys/support';

/**
 * What a browser opens with no `?core=` (step 8): the engine in the page
 * when the build holds it, else the old engine; `?core=old` is the old
 * engine either way. And a returning visitor's work: the song this browser
 * kept on the old engine comes in by itself on the first open, once, as a
 * project of the page's own, with its song; the old data is left as it was.
 */

const STAGED = existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json'));

type Session = { patch: { nodes: Map<string, unknown> }; request(line: string): Promise<{ lines: Array<{ head: string; rest: string }> }> };

/** Whether this page runs the engine in the page: its audio and node are there for a browser test (`webCore.ts`). */
const onPageEngine = (page: Page) => page.evaluate(() => '__ojWebCore' in window);

/** What the engine answers `line`; nothing while the page has no session yet. */
const asked = (page: Page, line: string) =>
    page.evaluate(async (line) => {
        const session = (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session;
        return session ? (await session.request(line)).lines.map((l) => `${l.head} ${l.rest}`) : [];
    }, line);

test('a browser page with no ?core= opens on the engine in the page when the build holds it, else on the old one', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await expect(page.locator('#root')).not.toBeEmpty();
    expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
    if (STAGED) {
        await expect(page.getByTestId('web-project-name')).toBeVisible({ timeout: 30_000 });
        await expect.poll(() => onPageEngine(page), { timeout: 30_000 }).toBe(true);
        // The shipped example plays, through the same canvas.
        await expect.poll(() => page.evaluate(() => (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session.patch.nodes.size ?? 0), { timeout: 30_000 }).toBeGreaterThan(0);
        expect(await page.evaluate(() => location.search)).toBe('');
    } else {
        // A build without the engine for a page keeps the old engine: no dead page.
        await expect(page.getByRole('dialog', { name: /made music with a computer before/i })).toBeVisible();
        expect(await onPageEngine(page)).toBe(false);
        await expect(page.getByTestId('web-project-name')).toHaveCount(0);
    }
    expect(errors).toEqual([]);
});

test('?core=old opens the old engine, and ?core=web the engine in the page, whatever the build', async ({ page }) => {
    await page.goto(OLD_ENGINE_PAGE);
    await expect(page.getByRole('dialog', { name: /made music with a computer before/i })).toBeVisible();
    await expect(page.getByTestId('web-project-name')).toHaveCount(0);
    expect(await onPageEngine(page)).toBe(false);
    test.skip(!STAGED, 'the engine for a page is not staged: run `bun run build:core-web`');
    await page.goto('/?core=web');
    await expect(page.getByTestId('web-project-name')).toBeVisible({ timeout: 30_000 });
    expect(await onPageEngine(page)).toBe(true);
});

test('a returning visitor finds the song they kept on the old engine, brought in by itself, once', async ({ page }) => {
    test.skip(!STAGED, 'the engine for a page is not staged: run `bun run build:core-web`');
    // What the old app wrote as its tab closed: the canvas, its arrangement and the project's name.
    const old = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'core', '__tests__', 'fixtures', 'old', 'two-takes.workflow.json'), 'utf8')) as { nodes: unknown[]; connections: unknown[]; arrangement: unknown };
    const backup = JSON.stringify({ v: 1, timestamp: 1, projectName: 'Night set', nodes: old.nodes, edges: old.connections, arrangement: old.arrangement });
    await page.addInitScript((text) => {
        if (!localStorage.getItem('openjammer-emergency-backup')) localStorage.setItem('openjammer-emergency-backup', text);
    }, backup);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');

    // It opens as a project of its own, with its canvas and its song, and says what did not come.
    await expect(page.getByTestId('web-project-name')).toHaveText('Night set', { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session.patch.nodes.size ?? 0), { timeout: 30_000 }).toBeGreaterThan(1);
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length, { timeout: 20_000 }).toBe(2);
    const report = page.getByRole('dialog', { name: 'Imported Night set' });
    if (await report.count()) await report.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('web-old-song')).toHaveCount(0);
    await page.getByRole('button', { name: 'Versions' }).click();
    await expect(page.getByTestId('web-version').last()).toContainText('Imported');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => localStorage.getItem('openjammer-emergency-backup'))).toBe(backup);
    expect(await page.evaluate(() => localStorage.getItem('openjammer:core-web-imported'))).not.toBeNull();

    // Once: the next open is the same project, and nothing is brought in again.
    const projects = () => page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const folder = await (await root.getDirectoryHandle('openjammer-core')).getDirectoryHandle('projects');
        let n = 0;
        for await (const _ of (folder as unknown as { keys(): AsyncIterable<string> }).keys()) n++;
        return n;
    });
    const before = await projects();
    await page.reload();
    await expect(page.getByTestId('web-project-name')).toHaveText('Night set', { timeout: 30_000 });
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length, { timeout: 20_000 }).toBe(2);
    expect(await projects()).toBe(before);
    expect(await page.evaluate(() => localStorage.getItem('openjammer-emergency-backup'))).toBe(backup);
    expect(errors).toEqual([]);
});
