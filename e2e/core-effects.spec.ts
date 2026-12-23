import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { showCanvas } from './journeys/coreSupport';

/**
 * An effect's card is a picture of what it does to a sound, and a bead in it is
 * where a hand takes hold (`src/components/Nodes/effects`). With a real mouse,
 * on the page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const bead = (page: Page, node: string, at = 0) => card(page, node).locator(`[data-bead="${at}"] circle`);
const edit = (page: Page, lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines), lines);
/** What an input holds, as the engine has it. */
const holds = (page: Page, node: string, port: string) =>
    page.evaluate(([node, port]) => Number((window as unknown as Core).__ojCore.session.patch.nodes.get(node!)?.sets.get(port!) ?? NaN), [node, port]);
const middle = async (page: Page, node: string, at = 0) => {
    const box = (await bead(page, node, at).boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

async function withEffect(page: Page, kind: string): Promise<void> {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect((await edit(page, [`node fx ${kind}`, 'node wobble ctl.lfo', 'layout node fx place x=700 y=420', 'layout node wobble place x=60 y=420'])).ok).toBe(true);
    await expect(card(page, 'fx')).toBeVisible();
    // No timeline over the cards, and all at rest.
    await showCanvas(page);
    let last = NaN;
    await expect.poll(async () => { const { x } = (await card(page, 'fx').boundingBox())!; const still = x === last; last = x; return still; }, { intervals: [150] }).toBe(true);
}

test('a filter is turned by its curve: the bead stays under the hand, and one undo takes it back', async ({ page }) => {
    await withEffect(page, 'audio.filter');
    const [x, y] = await middle(page, 'fx');
    const before = (await card(page, 'fx').boundingBox())!;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 40, y - 15, { steps: 8 });
    const [hx, hy] = await middle(page, 'fx');
    expect(Math.abs(hx - (x - 40))).toBeLessThan(1.5);
    expect(Math.abs(hy - (y - 15))).toBeLessThan(1.5);
    await page.mouse.up();
    await expect.poll(() => holds(page, 'fx', 'cutoff')).toBeLessThan(700);
    expect(await holds(page, 'fx', 'resonance')).toBeGreaterThan(1);
    // The card itself neither moved nor opened.
    const after = (await card(page, 'fx').boundingBox())!;
    expect([after.x, after.y, after.height]).toEqual([before.x, before.y, before.height]);

    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'fx', 'cutoff')).toBeNaN();
    await expect.poll(async () => Math.abs((await middle(page, 'fx'))[0] - x)).toBeLessThan(1);
});

test('the second echo of a delay is how much comes back', async ({ page }) => {
    await withEffect(page, 'audio.delay');
    const [x, y] = await middle(page, 'fx', 1);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 60, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => holds(page, 'fx', 'feedback')).toBe(0);
    expect(await holds(page, 'fx', 'mix')).toBeNaN();
});

test('a press beside the beads is the card\'s: it opens, with the filter\'s ways as curves', async ({ page }) => {
    await withEffect(page, 'audio.filter');
    await openCard(page, 'fx');
    const notch = card(page, 'fx').getByRole('tab', { name: 'Notch' });
    await notch.click();
    await expect.poll(() => holds(page, 'fx', 'mode')).toBe(3);
    await expect(card(page, 'fx').getByRole('slider', { name: 'cutoff' })).toBeVisible();
});

test('what a cable turns moves in the picture, and its dial comes out with the cable', async ({ page }) => {
    await withEffect(page, 'audio.filter');
    await expect(card(page, 'fx').getByRole('slider', { name: 'cutoff' })).toBeHidden();
    expect((await edit(page, ['node sweep ctl.scale low=200 high=8000', 'wire wobble.value -> sweep.value', 'wire sweep.value -> fx.cutoff'])).ok).toBe(true);
    await expect(card(page, 'fx').getByRole('slider', { name: 'cutoff' })).toBeVisible();
    await expect(card(page, 'fx').getByRole('slider', { name: 'resonance' })).toBeHidden();
    const seen = new Set<number>();
    await expect.poll(async () => seen.add(Math.round((await middle(page, 'fx'))[0])).size, { timeout: 10_000 }).toBeGreaterThan(4);
});
