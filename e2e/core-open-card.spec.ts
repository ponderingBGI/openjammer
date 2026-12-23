import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';

/**
 * An open card says each input once: a dial has its socket under it
 * (`Jack`, `src/core/faceInputs.ts`), and a dial that a cable turns moves by
 * itself. On the page's own engine and the patch the app starts with.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const socket = (page: Page, node: string, port: string) => page.locator(`[data-node-id="${node}"][data-port-id="${port}"]`);
type Core = { __ojCore: { session: { patch: { wires: Map<string, string> }; request(line: string): Promise<unknown> } } };
const wire = (page: Page, input: string) => page.evaluate((input) => (window as unknown as Core).__ojCore.session.patch.wires.get(input), input);

for (const [width, height] of [[1440, 900], [1280, 720]] as const) {
    test(`the open synth is whole, clear of the transport, with every input there once at ${width} by ${height}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.goto('/?core=web');
        await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
        await openCard(page, 'synth');
        const box = (await card(page, 'synth').boundingBox())!;
        const pill = (await page.locator('.oj-transport').first().boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(pill.y);
        for (const port of ['notes', 'attack', 'release', 'level', 'bend', 'range', 'sustain']) {
            await expect(socket(page, 'synth', port)).toHaveCount(1);
            await expect(socket(page, 'synth', port)).toBeVisible();
        }
        await expect(card(page, 'synth').getByRole('slider')).toHaveCount(5);
        await expect(card(page, 'synth').getByRole('checkbox', { name: 'Sustain' })).toHaveCount(1);
    });
}

test('a cable let go on a dial turns it, and pulled from there only that one comes', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await openCard(page, 'keys');

    // Over the synth the card opens, and its dials show their sockets.
    await socket(page, 'keys', 'wheel').hover();
    await page.mouse.down();
    const box = (await card(page, 'synth').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 8 });
    await expect(socket(page, 'synth', 'release')).toBeVisible();
    await socket(page, 'synth', 'release').hover();
    await page.mouse.up();
    await expect.poll(() => wire(page, 'synth.release')).toBe('keys.wheel');

    // The dial is the cable's now: it stands where the wheel stands, and no key turns it.
    const release = card(page, 'synth').getByRole('slider', { name: 'release' });
    await expect(release).toHaveAttribute('aria-readonly', 'true');
    await expect(release).toHaveAttribute('aria-valuenow', '0');
    // The rope into the synth goes in at its notes, as before.
    await expect(socket(page, 'synth', 'release')).toHaveAttribute('data-goes-in', 'notes');
    expect(await wire(page, 'synth.notes')).toBe('keys.notes');
});
