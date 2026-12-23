import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * What a browser opens with no `?core=`: the engine in the page, and so does
 * a page that asks for the old engine (`?core=old`, `?core=0`), which is no
 * more. A build without that engine says so on the page rather than falling
 * back. And a returning visitor's work: the song this browser
 * kept on the old engine comes in by itself on the first open, once, as a
 * project of the page's own, with its song, before the page shows a project
 * (the example is never shown to them); the old data is left as it was. One
 * that comes in late never stops what plays: the `Old song` chip opens it.
 */

const STAGED = existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json'));

type Session = { patch: { nodes: Map<string, unknown> }; request(line: string): Promise<{ lines: Array<{ head: string; rest: string }> }> };

/** Whether this page runs the engine in the page: its audio and node are there for a browser test (`webCore.ts`). */
const onPageEngine = (page: Page) => page.evaluate(() => '__ojWebCore' in window);
/** How many nodes the patch has: none until the engine has it, and a key pressed before then plays nothing. */
const nodesOf = (page: Page) => page.evaluate(() => (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session.patch.nodes.size ?? 0);

/** What the old app wrote as its tab closed: the canvas, its arrangement and the project's name. */
function oldBackup(): string {
    const old = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'core', '__tests__', 'fixtures', 'old', 'two-takes.workflow.json'), 'utf8')) as { nodes: unknown[]; connections: unknown[]; arrangement: unknown };
    return JSON.stringify({ v: 1, timestamp: 1, projectName: 'Night set', nodes: old.nodes, edges: old.connections, arrangement: old.arrangement });
}

/** Every name the project bar showed, in every document of this tab, a reload included. */
const NAMES_SEEN = 'e2e-project-names-seen';
function recordNames() {
    const key = 'e2e-project-names-seen';
    const seen = () => JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[];
    new MutationObserver(() => {
        const name = document.querySelector('[data-testid="web-project-name"]')?.textContent;
        if (name && !seen().includes(name)) sessionStorage.setItem(key, JSON.stringify([...seen(), name]));
    }).observe(document, { subtree: true, childList: true, characterData: true });
}

/** How many projects the page keeps. */
const projectCount = (page: Page) =>
    page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const folder = await (await root.getDirectoryHandle('openjammer-core')).getDirectoryHandle('projects');
        let n = 0;
        // Each project is a folder; the folder also holds the page's `.probe` file.
        for await (const [, handle] of (folder as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) if (handle.kind === 'directory') n++;
        return n;
    });

/** How loud the engine's node plays now: the RMS of a few blocks, read off an analyser beside it. */
function loudness(page: Page): Promise<number> {
    return page.evaluate(async () => {
        const web = (window as unknown as { __ojWebCore: { context: AudioContext; node: AudioWorkletNode } }).__ojWebCore;
        const probe = web as unknown as { analyser?: AnalyserNode };
        if (!probe.analyser) {
            probe.analyser = web.context.createAnalyser();
            probe.analyser.fftSize = 2048;
            web.node.connect(probe.analyser);
        }
        const samples = new Float32Array(2048);
        let most = 0;
        for (let i = 0; i < 5; i++) {
            await new Promise((resolve) => setTimeout(resolve, 60));
            probe.analyser.getFloatTimeDomainData(samples);
            most = Math.max(most, Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length));
        }
        return most;
    });
}

/** What the engine answers `line`; nothing while the page has no session yet. */
const asked = (page: Page, line: string) =>
    page.evaluate(async (line) => {
        const session = (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session;
        return session ? (await session.request(line)).lines.map((l) => `${l.head} ${l.rest}`) : [];
    }, line);

test('a browser page with no ?core= opens on the engine in the page, and a build without it says so', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await expect(page.locator('#root')).not.toBeEmpty();
    expect(await page.evaluate(() => self.crossOriginIsolated)).toBe(true);
    if (STAGED) {
        await expect(page.getByTestId('web-project-name')).toBeVisible({ timeout: 30_000 });
        await expect.poll(() => onPageEngine(page), { timeout: 30_000 }).toBe(true);
        // The patch the app starts with, through the same canvas.
        await expect.poll(() => nodesOf(page), { timeout: 30_000 }).toBeGreaterThan(0);
        expect(await page.evaluate(() => location.search)).toBe('');
    } else {
        // A build without the engine for a page has no other engine to fall back on: it says so.
        await expect(page.getByTestId('web-engine-pill')).toBeVisible({ timeout: 30_000 });
        expect(await onPageEngine(page)).toBe(false);
    }
    expect(errors).toEqual([]);
});

test('a page that asks for the old engine, or for ?core=web, gets the engine in the page', async ({ page }) => {
    test.skip(!STAGED, 'the engine for a page is not staged: run `bun run build:core-web`');
    for (const address of ['/?core=old', '/?core=0', '/?core=web']) {
        await page.goto(address);
        await expect(page.getByTestId('web-project-name'), address).toBeVisible({ timeout: 30_000 });
        // The name shows as the project opens; the engine is up a moment later.
        await expect.poll(() => onPageEngine(page), { timeout: 30_000 }).toBe(true);
    }
});

test('a returning visitor finds the song they kept on the old engine, brought in by itself, once, and never sees the example', async ({ page }) => {
    test.skip(!STAGED, 'the engine for a page is not staged: run `bun run build:core-web`');
    const backup = oldBackup();
    await page.addInitScript((text) => {
        if (!localStorage.getItem('openjammer-emergency-backup')) localStorage.setItem('openjammer-emergency-backup', text);
    }, backup);
    await page.addInitScript(recordNames);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let loads = 0;
    page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) loads++;
    });
    await page.goto('/');

    // It opens as a project of its own, with its canvas and its song, and says what did not come.
    await expect(page.getByTestId('web-project-name')).toHaveText('Night set', { timeout: 30_000 });
    await expect.poll(() => nodesOf(page), { timeout: 30_000 }).toBeGreaterThan(1);
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length, { timeout: 20_000 }).toBe(2);
    const report = page.getByRole('dialog', { name: 'Imported Night set' });
    if (await report.count()) await report.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByTestId('web-old-song')).toHaveCount(0);
    await page.getByRole('button', { name: 'Versions' }).click();
    await expect(page.getByTestId('web-version').last()).toContainText('Imported');
    await page.keyboard.press('Escape');
    expect(await page.evaluate(() => localStorage.getItem('openjammer-emergency-backup'))).toBe(backup);
    expect(await page.evaluate(() => localStorage.getItem('openjammer:core-web-imported'))).not.toBeNull();
    // It came in before the page showed a project: the example was never shown, nor made, and nothing reloaded.
    expect(await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[], NAMES_SEEN)).toEqual(['Night set']);
    expect(loads).toBe(1);
    expect(await projectCount(page)).toBe(1);

    // Once: the next open is the same project, and nothing is brought in again.
    const projects = () => projectCount(page);
    const before = await projects();
    await page.reload();
    await expect(page.getByTestId('web-project-name')).toHaveText('Night set', { timeout: 30_000 });
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length, { timeout: 20_000 }).toBe(2);
    expect(await projects()).toBe(before);
    expect(await page.evaluate(() => localStorage.getItem('openjammer-emergency-backup'))).toBe(backup);
    expect(errors).toEqual([]);
});

test('an old song that comes in late never stops what plays: the Old song chip opens it', async ({ page }) => {
    test.skip(!STAGED, 'the engine for a page is not staged: run `bun run build:core-web`');
    const backup = oldBackup();
    await page.addInitScript((text) => {
        if (!localStorage.getItem('openjammer-emergency-backup')) localStorage.setItem('openjammer-emergency-backup', text);
        // Slow storage: the import's first write takes 8 s, longer than the page waits for it; once.
        const real = FileSystemFileHandle.prototype.createWritable;
        FileSystemFileHandle.prototype.createWritable = async function (this: FileSystemFileHandle, ...args: Parameters<typeof real>) {
            if (this.name === 'start.json' && !sessionStorage.getItem('e2e-slowed')) {
                sessionStorage.setItem('e2e-slowed', '1');
                await new Promise((resolve) => setTimeout(resolve, 8000));
            }
            return real.apply(this, args);
        };
    }, backup);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let loads = 0;
    page.on('framenavigated', (frame) => {
        if (frame === page.mainFrame()) loads++;
    });
    await page.goto('/');

    // The page did not wait past its limit: it opened what it had, and the person plays it.
    await expect(page.getByTestId('web-project-name')).toHaveText('Untitled', { timeout: 30_000 });
    await expect.poll(() => onPageEngine(page), { timeout: 30_000 }).toBe(true);
    await expect.poll(() => nodesOf(page), { timeout: 30_000 }).toBeGreaterThan(0);
    // The patch is known a moment before its keyboard is on screen, and a key plays only from then on.
    await expect(page.locator('[data-core-key]').first()).toBeVisible();
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await page.evaluate(() => ((window as unknown as { e2eSameDocument?: boolean }).e2eSameDocument = true));
    expect(await page.evaluate(() => localStorage.getItem('openjammer:core-web-carried'))).toBeNull();

    // The import ends while it plays: the project is made, and nothing moves.
    await expect.poll(() => page.evaluate(() => localStorage.getItem('openjammer:core-web-carried')), { timeout: 30_000 }).not.toBeNull();
    await page.waitForTimeout(1500);
    expect(await page.evaluate(() => (window as unknown as { e2eSameDocument?: boolean }).e2eSameDocument)).toBe(true);
    expect(loads).toBe(1);
    await expect(page.getByTestId('web-project-name')).toHaveText('Untitled');
    expect(await loudness(page)).toBeGreaterThan(0.01);
    expect(await page.evaluate(() => localStorage.getItem('openjammer:core-web-imported'))).toBeNull();

    // When they choose: the chip opens the project already made, not a second one.
    await page.getByTestId('web-old-song').click();
    await expect(page.getByTestId('web-project-name')).toHaveText('Night set', { timeout: 30_000 });
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length, { timeout: 20_000 }).toBe(2);
    expect(await projectCount(page)).toBe(2);
    expect(await page.evaluate(() => localStorage.getItem('openjammer:core-web-imported'))).not.toBeNull();
    expect(await page.evaluate(() => localStorage.getItem('openjammer:core-web-carried'))).toBeNull();
    await expect(page.getByTestId('web-old-song')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('openjammer-emergency-backup'))).toBe(backup);
    expect(errors).toEqual([]);
});
