import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/** A track doubled in the app: two channels, so what is done to the one is not heard on the other. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; graphSnapshot(): { nodes: { id: string }[]; connections: { sourceNodeId: string; targetNodeId: string }[] } } };

const edit = (page: Page, lines: string) => page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines);
const cables = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().connections.map((wire) => `${wire.sourceNodeId} > ${wire.targetNodeId}`).filter((cable) => cable.includes('filter')).sort());
const add = async (page: Page, name: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(name);
    await page.keyboard.press('Enter');
};
/** What the engine has cabled for the sound. */
const wires = (page: Page) => page.evaluate(() => [...(window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch.wires].filter(([, from]) => from.endsWith('.audio')).map(([to, from]) => `${from} > ${to}`).sort());
/** The same once no more come. */
async function atRest(page: Page): Promise<string[]> {
    let last: string[] = [];
    await expect.poll(async () => {
        const before = last;
        last = await wires(page);
        return last.join() === before.join();
    }, { intervals: [400] }).toBe(true);
    return last;
}

test('a doubled track has an effect and a fader of its own', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x4 C3+G3:4')).toBe(true);
    await page.locator('[data-canvas-node-root="synth"]').click({ position: { x: 20, y: 12 } });
    await add(page, 'filter');
    await expect.poll(async () => (await cables(page)).length).toBe(2);
    const before = await cables(page);
    await showArrangement(page);
    await settleField(page);
    const heads = page.locator('.arrangement-track');
    await expect(heads).toHaveCount(1);
    await heads.first().locator('.arrangement-track__name').click();
    await page.keyboard.press('ControlOrMeta+d');
    await expect(heads).toHaveCount(2);
    await expect.poll(() => cables(page)).toHaveLength(before.length * 2);

    // The first one silent, the second plays on; its own effect closed, nothing is left.
    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page), { timeout: 8_000 }).toBeGreaterThan(0.01);
    await heads.first().hover();
    await heads.first().getByRole('button', { name: /^Mute/ }).click();
    await page.waitForTimeout(700);
    const alone = await loudness(page);
    expect(alone).toBeGreaterThan(0.005);
    await page.keyboard.press('Space');

    for (let steps = 0; steps < 2; steps++) await page.keyboard.press('ControlOrMeta+z');
    await expect(heads).toHaveCount(1);
    await expect.poll(() => cables(page)).toEqual(before);
    // And with one step forward it is there again, effect and all.
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(heads).toHaveCount(2);
    await expect.poll(() => cables(page)).toHaveLength(before.length * 2);
});

test('a clip with an effect let go below the lanes takes it to a track of its own, and undo leaves nothing behind', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x2 C3+G3:4')).toBe(true);
    await page.locator('[data-canvas-node-root="synth"]').click({ position: { x: 20, y: 12 } });
    await add(page, 'distortion');
    await showArrangement(page);
    await settleField(page);
    const clip = page.locator('.arrangement-clip[data-clip-id]');
    await clip.click({ position: { x: 40, y: 12 } });
    await add(page, 'filter');
    await expect.poll(() => wires(page)).toContain('distortion.audio > filter.audio');
    const before = await atRest(page);

    const box = (await clip.boundingBox())!;
    await page.mouse.move(box.x + 100, box.y + 44);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + box.height + 60, { steps: 8 });
    await page.mouse.up();
    await expect(page.locator('.arrangement-track')).toHaveCount(2);
    await expect.poll(async () => (await wires(page)).some((wire) => wire.includes('filter_on_'))).toBe(true);
    const moved = await atRest(page);
    // One of each for the new track, and the first has no filter left.
    expect(moved.filter((wire) => /> filter\S*\.audio$/.test(wire))).toEqual([expect.stringMatching(/^distortion-2\.audio > filter_on_/)]);

    for (let round = 0; round < 2; round++) {
        await page.keyboard.press('ControlOrMeta+z');
        await expect(page.locator('.arrangement-track')).toHaveCount(1);
        expect(await atRest(page)).toEqual(before);
        await page.keyboard.press('ControlOrMeta+Shift+z');
        await expect(page.locator('.arrangement-track')).toHaveCount(2);
        expect(await atRest(page)).toEqual(moved);
    }
});

test('doubled twice as fast as the keys go, each has an effect of its own', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x2 C3+G3:4')).toBe(true);
    await page.locator('[data-canvas-node-root="synth"]').click({ position: { x: 20, y: 12 } });
    await add(page, 'filter');
    await expect.poll(async () => (await cables(page)).length).toBe(2);
    await showArrangement(page);
    await settleField(page);
    await page.locator('.arrangement-track__name').first().click();
    await page.keyboard.press('ControlOrMeta+d');
    await page.keyboard.press('ControlOrMeta+d');
    await expect(page.locator('.arrangement-track')).toHaveCount(3);
    await expect.poll(() => cables(page)).toHaveLength(6);
});

test('a curve drawn for an effect turns the one of the doubled track too', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'track riff -> synth\nnotes riff 1 x4 C3+G3:4')).toBe(true);
    await page.locator('[data-canvas-node-root="synth"]').click({ position: { x: 20, y: 12 } });
    await add(page, 'filter');
    await expect.poll(async () => (await cables(page)).length).toBe(2);
    // Next to nothing goes through until the second bar.
    expect(await edit(page, 'automate filter.cutoff 1.1=20 1.4=20 2.1=8000')).toBe(true);
    await showArrangement(page);
    await settleField(page);
    const heads = page.locator('.arrangement-track');
    await heads.first().locator('.arrangement-track__name').click();
    await page.keyboard.press('ControlOrMeta+d');
    await expect(heads).toHaveCount(2);
    await expect.poll(() => cables(page)).toHaveLength(4);
    await atRest(page);

    await heads.first().hover();
    await heads.first().getByRole('button', { name: /^Mute/ }).click();
    await page.keyboard.press('Home');
    await page.locator('.oj-transport__play').click();
    await page.waitForTimeout(500);
    const dark = await loudness(page);
    await expect.poll(() => loudness(page), { timeout: 8_000 }).toBeGreaterThan(Math.max(0.005, dark * 5));
});
