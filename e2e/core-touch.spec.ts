import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, needsPageCore } from './journeys/coreSupport';

/** Fingers on the canvas (`src/components/Canvas/touch.ts`). Only Chromium lets a test lay a finger down. */
needsPageCore();
test.use({ hasTouch: true });
test.skip(({ browserName }) => browserName !== 'chromium', 'touch comes in through the DevTools protocol');

type Spot = [number, number];

async function hand(page: Page) {
    const devtools = await page.context().newCDPSession(page);
    const say = (type: 'touchStart' | 'touchMove' | 'touchEnd', at: Spot[]) =>
        devtools.send('Input.dispatchTouchEvent', { type, touchPoints: at.map(([x, y], id) => ({ x, y, id })) });
    return {
        /** Every finger from where it is to where it goes. */
        async pull(...fingers: [from: Spot, to: Spot][]) {
            await say('touchStart', fingers.map(([from]) => from));
            for (let step = 1; step <= 10; step++) {
                await say('touchMove', fingers.map(([from, to]) => [from[0] + ((to[0] - from[0]) * step) / 10, from[1] + ((to[1] - from[1]) * step) / 10]));
            }
            await say('touchEnd', []);
        },
        down: (at: Spot) => say('touchStart', [at]),
        up: () => say('touchEnd', []),
    };
}

const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const boxOf = async (page: Page, id: string) => (await card(page, id).boundingBox())!;
const socket = async (page: Page, id: string, port: string): Promise<Spot> => {
    const at = (await card(page, id).locator(`[data-port-id="${port}"]`).first().boundingBox())!;
    return [at.x + at.width / 2, at.y + at.height / 2];
};
const heardBySpeaker = (page: Page) => page.evaluate(() => window.__ojCore?.session.patch.wires.get('out.audio') ?? null);

test.beforeEach(async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await expect(card(page, 'keys').locator('[data-core-key]').first()).toBeVisible();
});

test('one finger moves the paper, a card and a cable, and two zoom the canvas', async ({ page }) => {
    const finger = await hand(page);
    const { x, y, width } = await boxOf(page, 'keys');
    await finger.pull([[x + 20, y - 25], [x + 60, y - 5]]);
    await expect.poll(async () => Math.round((await boxOf(page, 'keys')).x - x)).toBe(40);

    const synth = await boxOf(page, 'synth');
    await finger.pull([[synth.x + synth.width / 2, synth.y + 12], [synth.x + synth.width / 2, synth.y + 52]]);
    await expect.poll(async () => Math.round((await boxOf(page, 'synth')).y - synth.y)).toBe(40);

    // The cable off the speaker, and back on.
    const speaker = await socket(page, 'out', 'audio');
    const free: Spot = [speaker[0] - 40, speaker[1] - 90];
    await finger.pull([speaker, free]);
    await expect.poll(() => heardBySpeaker(page)).toBeNull();
    await page.keyboard.press('Escape');
    await finger.pull([await socket(page, 'synth', 'audio'), await socket(page, 'out', 'audio')]);
    await expect.poll(() => heardBySpeaker(page)).toBe('synth.audio');

    const before = await boxOf(page, 'keys');
    const above = before.y - 25;
    await finger.pull([[before.x + 60, above], [before.x + 40, above]], [[before.x + 120, above], [before.x + 140, above]]);
    await expect.poll(async () => (await boxOf(page, 'keys')).width / width).toBeGreaterThan(1.4);
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
});

test('a finger that stays opens the tools of a card, and on the paper an ask', async ({ page }) => {
    const finger = await hand(page);
    const synth = await boxOf(page, 'synth');
    await finger.down([synth.x + 60, synth.y + 12]);
    await expect(page.getByRole('menu')).toBeVisible();
    await finger.up();
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);

    await finger.down([synth.x + 60, synth.y - 25]);
    await expect(page.getByRole('dialog', { name: 'Ask' })).toBeVisible();
    await finger.up();
    await expect(page.getByRole('dialog', { name: 'Ask' })).toBeVisible();
});

test('two fingers zoom the timeline, also on a clip, which stays where it is', async ({ page }) => {
    const finger = await hand(page);
    const key = (await card(page, 'keys').locator('[data-core-key]').nth(4).boundingBox())!;
    const note: Spot = [key.x + key.width / 2, key.y + key.height * 0.85];
    await finger.pull([note, note]);
    const drawn = page.locator('.arrangement-ink__keep');
    await expect(drawn).toBeAttached();
    await page.keyboard.press('Enter');
    const clip = page.locator('.arrangement-clip');
    await expect(clip).toHaveCount(1);

    const before = (await clip.boundingBox())!;
    const y = before.y + before.height * 0.6;
    const starts = () => page.evaluate(() => (window as unknown as { __openjammerE2E: { snapshot(): { tracks: { clips: { startTick: number; lengthTick: number }[] }[] } } }).__openjammerE2E.snapshot().tracks.flatMap(({ clips }) => clips.map(({ startTick, lengthTick }) => [startTick, lengthTick])));
    const was = await starts();
    const [from, to] = [before.x + before.width * 0.3, before.x + before.width * 0.7];
    await finger.pull([[from, y], [from - 10, y]], [[to, y], [to + 60, y]]);
    await expect.poll(async () => (await clip.boundingBox())!.width / before.width).toBeGreaterThan(1.8);
    expect(await starts()).toEqual(was);
});
