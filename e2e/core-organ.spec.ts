import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { openCard } from './helpers/openCard';
import { loudness, showCanvas } from './journeys/coreSupport';

/**
 * An organ is played with its drawbars and its speaker (`src/components/Nodes/drawn/Drawbars.tsx`).
 * With a real mouse, on the page's own engine.
 */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

const organ = (page: Page) => page.locator('[data-canvas-node-root="organ"]');
/** How far out the bars are, as the card says it, and what the engine was told. */
const bars = (page: Page) => organ(page).locator('[data-bar]').evaluateAll((all) => all.map((bar) => Number(bar.getAttribute('aria-valuenow'))));
const told = (page: Page, port: string) => page.evaluate((port) => {
    const core = (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore;
    return core.session.patch.nodes.get('organ')?.sets.get(port);
}, port);
/** A place in the drawing, on the screen. */
async function at(page: Page, x: number, y: number): Promise<[number, number]> {
    const box = (await organ(page).locator('[data-drawbars]').boundingBox())!;
    return [box.x + (x * box.width) / 232, box.y + (y * box.height) / 118];
}

test('its bars are pulled one by one or with the flat of the hand, each one undo, and its speaker is pressed', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    const made = await page.evaluate(() => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('edit', {
        lines: ['del synth', 'node organ instrument.organ', 'wire keys.notes -> organ.notes', 'wire organ.audio -> out.audio'].join('\n'),
    }));
    expect(made.ok, made.text).toBe(true);
    await expect(organ(page).locator('[data-bar]')).toHaveCount(9);
    let last = NaN;
    await expect.poll(async () => { const { x } = (await organ(page).boundingBox())!; const still = x === last; last = x; return still; }, { intervals: [150] }).toBe(true);
    const NEW = [8, 8, 8, 3, 0, 0, 0, 0, 2];
    expect(await bars(page)).toEqual(NEW);
    const before = (await organ(page).boundingBox())!;

    // The fifth bar by its end, five notches and a little out: it falls into the fifth.
    await page.mouse.move(...await at(page, 90, 25));
    await page.mouse.down();
    await page.mouse.move(...await at(page, 91, 77), { steps: 6 });
    await expect(organ(page).locator('.drawbars__reads')).toHaveText('2⅔′ 5');
    await page.mouse.up();
    expect(await bars(page)).toEqual([8, 8, 8, 3, 5, 0, 0, 0, 2]);
    await expect.poll(() => told(page, 'd223')).toBe('5');
    // It comes to rest in the notch, not where it was let go.
    await expect(organ(page).locator('[data-bar="4"] > g')).toHaveAttribute('transform', 'translate(0 50.00)');

    // Across all of them at one height.
    await page.mouse.move(...await at(page, 10, 55));
    await page.mouse.down();
    await page.mouse.move(...await at(page, 170, 55), { steps: 5 });
    await page.mouse.up();
    expect(await bars(page)).toEqual(NEW.map(() => 3));
    await page.keyboard.press('Control+z');
    await expect.poll(() => bars(page)).toEqual([8, 8, 8, 3, 5, 0, 0, 0, 2]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => bars(page)).toEqual(NEW);
    // No press moved or opened the card.
    expect(await organ(page).boundingBox()).toEqual(before);

    // It turns while it sounds, and speeds up when it is pressed.
    const horn = () => organ(page).locator('[data-turns="horn"]').getAttribute('transform');
    const still = await horn();
    await page.waitForTimeout(300);
    expect(await horn()).toBe(still);
    await keyboardOn(page);
    await page.keyboard.down('v');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    await expect.poll(horn).not.toBe(still);
    const speaker = organ(page).getByRole('switch', { name: 'Fast speaker' });
    await expect(speaker).toHaveAttribute('aria-checked', 'false');
    await page.mouse.click(...await at(page, 208, 42));
    await expect(speaker).toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => told(page, 'rotor')).toBe('1');
    await page.keyboard.up('v');

    // Opened, all of it fits in the window, with a socket for every bar.
    await openCard(page, 'organ');
    await expect(organ(page).locator('.drawbars__sockets .oj-jack')).toHaveCount(10);
    const open = (await organ(page).boundingBox())!;
    expect(open.y + open.height).toBeLessThan(page.viewportSize()!.height);
});
