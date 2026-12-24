import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, showArrangement } from './journeys/coreSupport';

/** A reverb that tracks share: put in from the timeline, and each track pulled into it by its head. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; graphSnapshot(): { connections: { sourceNodeId: string; targetNodeId: string }[] } } };
const cables = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().connections.map(({ sourceNodeId, targetNodeId }) => `${sourceNodeId} > ${targetNodeId}`).filter((cable) => !cable.startsWith('keys ') && !cable.includes('/')).sort());
const lane = (page: Page, name: string) => page.locator('.arrangement-track').filter({ has: page.locator('.arrangement-track__name', { hasText: new RegExp(`^${name}$`) }) });
const head = (page: Page, name: string) => lane(page, name).locator('.arrangement-track__header');
const sent = (page: Page, name: string) => page.getByRole('slider', { name: `${name} to Reverb` });
/** Pull the head of a track so many pixels sideways, held at the end while `held` looks. */
async function pull(page: Page, name: string, by: number, held?: () => Promise<void>) {
    const box = (await head(page, name).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + 10];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: 8 });
    await held?.();
    await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    const lines = ['node b audio.poly', 'wire b.audio -> out.audio', 'track One -> synth', 'track Two -> b', 'notes One 1 x8 C3:1/4', 'notes Two 1 x8 G3:4'].join('\n');
    expect(await page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines)).toBe(true);
    await showArrangement(page);
    await page.locator('.arrangement-corner').getByRole('button', { name: 'Share a reverb' }).click();
    await expect(lane(page, 'Reverb')).toBeVisible();
});

test('it hears a little of every track, and the heads say how much', async ({ page }) => {
    await expect.poll(() => cables(page)).toEqual(['b > out', 'b > reverb', 'reverb > out', 'synth > out', 'synth > reverb']);
    await expect(sent(page, 'One')).toHaveAttribute('aria-valuetext', '−12.0 dB');
    await expect(sent(page, 'Two')).toHaveAttribute('aria-valuetext', '−12.0 dB');
    // Pulled, the head says so at once, and its lane is not chosen for it.
    await pull(page, 'One', 40, () => expect(head(page, 'One')).toHaveClass(/is-turned-level/));
    await expect(sent(page, 'One')).toHaveAttribute('aria-valuetext', /^−[1-6]\.\d dB$/);
    await expect(lane(page, 'Reverb')).toHaveClass(/is-selected/);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(sent(page, 'One')).toHaveAttribute('aria-valuetext', '−12.0 dB');
    // All the way down, its cable goes; and comes back with the hand, or an undo.
    await pull(page, 'One', -300);
    await expect.poll(() => cables(page)).toEqual(['b > out', 'b > reverb', 'reverb > out', 'synth > out']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => cables(page)).toContain('synth > reverb');
    // A press chooses the track, and its head shows its level again.
    await head(page, 'One').click({ position: { x: 60, y: 10 } });
    await expect(sent(page, 'One')).toHaveCount(0);
    await expect(page.getByRole('slider', { name: 'One level' })).toHaveAttribute('aria-valuetext', '0.0 dB');
});

test('a track that is heard alone keeps its room, and one that is muted leaves it', async ({ page }) => {
    await lane(page, 'Two').locator('.arrangement-track__header').hover();
    await lane(page, 'Two').getByRole('button', { name: 'Mute Two' }).click();
    await page.locator('.oj-transport__play').click();
    // Short notes with rests after them: between them only the room is heard.
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.002);
    await head(page, 'One').hover();
    await lane(page, 'One').getByRole('button', { name: 'Solo One' }).click();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.002);
    await expect(lane(page, 'Reverb')).not.toHaveClass(/is-dimmed/);
    await expect(lane(page, 'Reverb').getByRole('button', { name: /^Solo/ })).toHaveCount(0);
});

test('it goes with its card and its lane, and one undo brings all of it back', async ({ page }) => {
    const all = ['b > out', 'b > reverb', 'reverb > out', 'synth > out', 'synth > reverb'];
    await expect.poll(() => cables(page)).toEqual(all);
    await head(page, 'Reverb').click({ position: { x: 60, y: 10 } });
    await page.keyboard.press('Delete');
    await expect(lane(page, 'Reverb')).toHaveCount(0);
    await expect.poll(() => cables(page)).toEqual(['b > out', 'synth > out']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(lane(page, 'Reverb')).toBeVisible();
    await expect.poll(() => cables(page)).toEqual(all);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(lane(page, 'Reverb')).toHaveCount(0);
    await expect.poll(() => cables(page)).toEqual(['b > out', 'synth > out']);
});
