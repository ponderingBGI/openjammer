import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';
import { endPlaying, loudness, showArrangement, showCanvas } from './journeys/coreSupport';

/**
 * A drum kit is played by hitting it (`src/components/Nodes/drawn/DrumKit.tsx`),
 * and what is hit is kept in the timeline like all that is played. With a real
 * mouse, on the page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { patch: { nodes: Map<string, unknown> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const drum = (page: Page, name: string) => card(page, 'kit').locator(`[data-drum="${name}"]`);
const lit = (page: Page, name: string) => drum(page, name).evaluate((group) => Number(getComputedStyle(group).getPropertyValue('--lit')));
/** How bright a drum gets while something is done: its light is gone again in a moment. */
async function brightest(page: Page, name: string, act: () => Promise<void>): Promise<number> {
    const seen = await drum(page, name).evaluateHandle((group) => {
        const light = { most: 0 };
        const look = () => {
            light.most = Math.max(light.most, Number(getComputedStyle(group).getPropertyValue('--lit')));
            requestAnimationFrame(look);
        };
        look();
        return light;
    });
    await act();
    await expect.poll(() => seen.evaluate(({ most }) => most)).toBeGreaterThan(0);
    return seen.evaluate(({ most }) => most);
}

async function withKit(page: Page, kind: string, ...lines: string[]): Promise<void> {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), [
        `node kit ${kind}`, 'unwire out.audio', 'wire kit.audio -> out.audio', 'layout node kit place x=420 y=330', ...lines,
    ])).toBe(true);
    await expect(card(page, 'kit')).toBeVisible();
    await showCanvas(page);
    let last = NaN;
    await expect.poll(async () => { const { x } = (await card(page, 'kit').boundingBox())!; const still = x === last; last = x; return still; }, { intervals: [150] }).toBe(true);
}
const middle = async (page: Page, name: string) => {
    const box = (await drum(page, name).locator('circle').first().boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

for (const kind of ['instrument.drums', 'audio.drums']) test(`a drum of ${kind} that is hit sounds, with no keyboard wired to it, and the card stays where it is`, async ({ page }) => {
    await withKit(page, kind);
    await expect(card(page, 'kit').locator('[data-sound]')).toHaveCount(0, { timeout: 30_000 });
    const before = (await card(page, 'kit').boundingBox())!;
    const [x, y] = await middle(page, 'Crash');
    await page.mouse.move(x, y);
    expect(await brightest(page, 'Crash', () => page.mouse.down())).toBeGreaterThan(0.3);
    expect(await lit(page, 'Kick')).toBe(0);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    // The hand slides on over the kit and strikes what it comes to.
    const [kx, ky] = await middle(page, 'Kick');
    expect(await brightest(page, 'Kick', () => page.mouse.move(kx, ky))).toBeGreaterThan(0.3);
    await page.mouse.up();
    expect(await card(page, 'kit').boundingBox()).toEqual(before);
    // It comes to rest by itself.
    await expect.poll(() => lit(page, 'Crash'), { timeout: 10_000 }).toBe(0);
});

test('the letters strike the drums that are chosen, and go back to the piano with a press on the synth\'s lane', async ({ page }) => {
    await withKit(page, 'instrument.drums');
    await keyboardOn(page);
    const letters = card(page, 'kit').locator('.key-letter');
    const piano = card(page, 'keys').locator('.core-piano');
    await expect(letters).toHaveCount(0);
    await expect(piano).toContainText('Z');
    await page.keyboard.press('z', { delay: 60 });
    await card(page, 'kit').locator('.oj-node__header').click();
    await expect(letters).toHaveText(['Z', 'X', 'C', 'V', 'B', 'N', 'M', ',', '.', '/']);
    await expect(piano).not.toContainText('Z');
    await expect(card(page, 'kit').locator('[data-sound]')).toHaveCount(0, { timeout: 30_000 });
    // The kick is under two fingers.
    for (const key of ['z', 'q']) expect(await brightest(page, 'Kick', () => page.keyboard.press(key, { delay: 60 }))).toBeGreaterThan(0.3);
    expect(await brightest(page, 'Snare', () => page.keyboard.press('x', { delay: 60 }))).toBeGreaterThan(0.3);
    await showArrangement(page);
    await expect(page.getByTestId('ink')).toHaveCount(2);
    await page.locator('.arrangement-track__header', { hasText: 'Synth' }).click();
    await expect(letters).toHaveCount(0);
    await expect(piano).toContainText('Z');
});

test('what is hit is kept in the timeline without Record, and the song plays it on the same drums', async ({ page }) => {
    await withKit(page, 'instrument.drums', 'unwire synth.notes', 'unwire synth.bend', 'unwire synth.wheel', 'unwire synth.pedal');
    for (const name of ['Kick', 'Snare', 'Kick']) {
        await page.mouse.move(...(await middle(page, name)));
        await page.mouse.down();
        await page.mouse.up();
    }
    await showArrangement(page);
    const ink = page.getByTestId('ink');
    await expect(ink.locator('i')).toHaveCount(3);
    await ink.getByRole('button', { name: 'Keep the 3 notes you played' }).click();
    await expect(ink).toHaveCount(0);
    await expect(page.locator('[data-clip-id]')).toHaveCount(1);
    await expect.poll(() => lit(page, 'Kick')).toBe(0);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => lit(page, 'Kick'), { intervals: [30], timeout: 10_000 }).toBeGreaterThan(0.2);
});

test('the buttons of a looper work in the page: Record begins a take', async ({ page }) => {
    await withKit(page, 'instrument.drums', 'node loop audio.looper', 'layout node loop place x=40 y=330');
    await expect(card(page, 'loop').getByText('Empty')).toBeVisible();
    await card(page, 'loop').getByRole('button', { name: /record/i }).first().click();
    await expect(card(page, 'loop').getByText('Recording', { exact: true })).toBeVisible();
});

test('lanes that would wear one colour are told apart, on their cards too, and keep theirs in the song', async ({ page }) => {
    // By their names both would be the same.
    await withKit(page, 'instrument.drums', 'node drums instrument.synth', 'node bass instrument.synth', 'layout node drums place x=60 y=330', 'layout node bass place x=60 y=560');
    await keyboardOn(page);
    for (const id of ['drums', 'bass']) {
        await card(page, id).locator('.oj-node__header').click();
        await expect.poll(() => page.evaluate((id) => [...(window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch.wires].some(([to, from]) => to.startsWith(`${id}.`) && from.startsWith('keys.')), id)).toBe(true);
        await page.keyboard.press('z', { delay: 60 });
    }
    await showArrangement(page);
    const tint = (of: Locator) => of.evaluate((element) => getComputedStyle(element).getPropertyValue('--track-tint'));
    const tints = async () => [await tint(card(page, 'drums').locator('.oj-node')), await tint(card(page, 'bass').locator('.oj-node'))];
    await expect(page.getByTestId('ink')).toHaveCount(2);
    const waiting = await tints();
    expect(waiting[0]).not.toBe(waiting[1]);
    expect(waiting.every(Boolean)).toBe(true);
    // In the order they were played, before and after there is a song, and above those nobody played yet.
    const lanes = () => page.locator('.arrangement-track__header').evaluateAll((heads) => heads.map((head) => getComputedStyle(head).getPropertyValue('--track-tint')).slice(0, 2));
    expect(await lanes()).toEqual(waiting);
    await endPlaying(page);
    await page.keyboard.press('Space');
    await expect(page.locator('.arrangement-clip[data-clip-id]')).toHaveCount(2);
    expect(await tints()).toEqual(waiting);
    expect(await lanes()).toEqual(waiting);
});
