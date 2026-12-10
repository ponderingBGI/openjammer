import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';

/**
 * The engine in the page (`?core=web`, plan step A13): no engine on the
 * computer. The page fetches and checks `public/core-web/`, starts the engine
 * on its audio thread, and the canvas shows the shipped example through the
 * same adapter as for a served patch. A value change is heard, and undo
 * takes it back, in the engine and in the sound.
 *
 * Its project is the page's own (step 2): kept in the page's files as it is
 * edited, back after a reload with its layout, even when the last write was
 * cut short; with versions to go back to; read only in a second tab; and
 * still playing, with a pill that says so, when the page may keep no files.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** How loud the engine's node plays now: the RMS of a few blocks, read off an analyser beside it. */
async function loudness(page: import('@playwright/test').Page): Promise<number> {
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

test('the page plays the example on its own engine; a change is heard and undone', async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const sockets: string[] = [];
    page.on('websocket', (socket) => sockets.push(socket.url()));
    await page.goto('/?core=web');

    const node = (id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
    for (const id of ['lfo', 'sweep', 'osc', 'lp', 'out']) await expect(node(id)).toBeVisible({ timeout: 30_000 });

    // A browser starts a page's sound once a person touched the page.
    await page.locator('body').click({ position: { x: 700, y: 700 } });
    const chip = page.getByTestId('core-audio');
    await expect(chip).toContainText('This browser');
    await expect(chip).toHaveAttribute('data-state', 'ok');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await page.screenshot({ path: testInfo.outputPath('playing.png') });

    // The saw's level down to nothing: the engine takes it and the page goes quiet.
    const level = node('osc').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('Home');
    const levelNow = () =>
        page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('osc')?.sets.get('level'));
    await expect.poll(levelNow).toBe('0');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);

    // Ctrl+Z: the engine's own undo, and the sound is back.
    await page.locator('body').click({ position: { x: 700, y: 700 } });
    await page.keyboard.press('Control+z');
    await expect.poll(levelNow).toBe('0.4');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);

    // Nothing left the page: no socket was opened, and nothing went wrong.
    expect(sockets).toEqual([]);
    expect(errors).toEqual([]);
});

type Page = import('@playwright/test').Page;

const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);

/** What the engine's session holds of a node: a value, or its place on the canvas. */
const levelOf = (page: Page) =>
    page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('osc')?.sets.get('level'));
const placeOf = (page: Page) =>
    page.evaluate(() => {
        const sets = (window as unknown as { __ojCore: { session: { layout: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.layout.nodes.get('osc')?.sets;
        return sets ? `${sets.get('x')},${sets.get('y')}` : null;
    });

async function opened(page: Page) {
    for (const id of ['lfo', 'sweep', 'osc', 'lp', 'out']) await expect(node(page, id)).toBeVisible({ timeout: 30_000 });
}

/** Turn the saw all the way down, from its slider. */
async function quieten(page: Page) {
    const level = node(page, 'osc').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('Home');
    await expect.poll(() => levelOf(page)).toBe('0');
}

/** Drag the saw's card by its top edge. */
async function moveSaw(page: Page, dx: number, dy: number) {
    const box = (await node(page, 'osc').boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 20 + dx, box.y + 10 + dy, { steps: 8 });
    await page.mouse.up();
}

test('the project is kept as it is edited: a reload brings the value and the layout back, even after a write cut short', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    await expect(page.getByTestId('web-project-name')).toHaveText('Wobble');

    await quieten(page);
    await moveSaw(page, 120, 80);
    await expect.poll(() => placeOf(page)).not.toBeNull();
    const place = await placeOf(page);

    await page.reload();
    await opened(page);
    expect(await levelOf(page)).toBe('0');
    expect(await placeOf(page)).toBe(place);
    // Nothing says saving went well: there is nothing to say.
    await expect(page.getByTestId('web-save-pill')).toHaveCount(0);

    // A write cut short: half a line at the end of the log, as a tab closed mid-write leaves it.
    await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const projects = await (await root.getDirectoryHandle('openjammer-core')).getDirectoryHandle('projects');
        for await (const [, handle] of (projects as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
            if (handle.kind !== 'directory') continue;
            const log = await (handle as FileSystemDirectoryHandle).getFileHandle('log');
            const writable = await log.createWritable({ keepExistingData: true });
            await writable.seek((await log.getFile()).size);
            await writable.write('p 9999999999999.0@cut set osc.lev');
            await writable.close();
        }
    });
    await page.reload();
    await opened(page);
    expect(await levelOf(page)).toBe('0');
    expect(await placeOf(page)).toBe(place);

    // Back to the first version: the saw is heard again; the step back is a version of its own.
    await page.getByRole('button', { name: 'Versions' }).click();
    const rows = page.getByTestId('web-version');
    await expect(rows.first()).toBeVisible();
    const before = await rows.count();
    await rows.last().click();
    await page.getByRole('button', { name: 'Go back' }).click();
    await expect.poll(() => levelOf(page)).toBe('0.4');
    await expect(rows).toHaveCount(before + 1);
    await expect(rows.first()).toContainText('Back to');
    await page.reload();
    await opened(page);
    expect(await levelOf(page)).toBe('0.4');
    expect(errors).toEqual([]);
});

test('a second tab on the project opens it read only and changes nothing', async ({ page, context }) => {
    await page.goto('/?core=web');
    await opened(page);
    await quieten(page);

    const second = await context.newPage();
    await second.goto('/?core=web');
    await opened(second);
    const pill = second.getByTestId('web-save-pill');
    await expect(pill).toHaveText('Read only');
    await expect(pill).toHaveAccessibleDescription('Open in another tab');
    // An edit there is refused by its engine: the value stays, here and in the first tab.
    const level = node(second, 'osc').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('End');
    await second.waitForTimeout(500);
    expect(await levelOf(second)).toBe('0');
    expect(await levelOf(page)).toBe('0');
    await expect(page.getByTestId('web-save-pill')).toHaveCount(0);

    // The first tab closed, the project is this tab's again on its next load.
    await page.close();
    await second.reload();
    await opened(second);
    await expect(second.getByTestId('web-save-pill')).toHaveCount(0);
});

test('with no files for the page, it still plays and says once that it cannot save', async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(StorageManager.prototype, 'getDirectory', { value: () => Promise.reject(new DOMException('The page may keep no files.', 'SecurityError')) });
    });
    const warned: string[] = [];
    page.on('console', (message) => message.type() === 'warning' && message.text().includes('cannot save') && warned.push(message.text()));
    await page.goto('/?core=web');
    await opened(page);
    const pill = page.getByTestId('web-save-pill');
    await expect(pill).toHaveText('Not saved');
    await expect(pill).toHaveAccessibleDescription(/may keep no files/);
    await page.locator('body').click({ position: { x: 700, y: 700 } });
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await quieten(page);
    // No versions and no projects to open: there is nowhere to keep them.
    await expect(page.getByRole('button', { name: 'Versions' })).toHaveCount(0);
    expect(warned).toHaveLength(1);
});
