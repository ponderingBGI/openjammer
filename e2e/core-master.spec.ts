import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, showArrangement } from './journeys/coreSupport';

/** The master: put in from the timeline, pulled by its line, and heard on the page's own engine. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; graphSnapshot(): { connections: { sourceNodeId: string; targetNodeId: string }[] } } };
/** The cables of the canvas from card to card, none inside one. */
const cables = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().connections.map(({ sourceNodeId, targetNodeId }) => `${sourceNodeId} > ${targetNodeId}`).filter((cable) => !cable.startsWith('keys ') && !cable.includes('/')).sort());
const button = (page: Page) => page.locator('.arrangement-corner').getByRole('button', { name: 'Master' });
const gain = (page: Page) => page.getByRole('slider', { name: 'Master gain' });
/** Take the line by its middle and pull it so many pixels down. */
async function pull(page: Page, by: number) {
    const box = (await gain(page).boundingBox())!;
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + by, { steps: 6 });
    await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    const lines = ['node b audio.poly', 'wire b.audio -> out.audio', 'track one -> synth', 'track two -> b', 'notes one 1 x8 C3:4', 'notes two 1 x8 G3:4'].join('\n');
    expect(await page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines)).toBe(true);
    await showArrangement(page);
    await button(page).click();
    await expect(gain(page)).toBeVisible();
});

test('all of the song goes through it, and what is added too, until it is taken out again', async ({ page }) => {
    await expect.poll(() => cables(page)).toEqual(['b > master', 'master > out', 'synth > master']);
    await page.getByRole('group', { name: 'Master' }).getByRole('button', { name: /^Master/ }).click();
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('reverb');
    await page.keyboard.press('Enter');
    await expect.poll(() => cables(page)).toEqual(['b > reverb', 'master > out', 'reverb > master', 'synth > reverb']);
    await button(page).click();
    await expect(gain(page)).toHaveCount(0);
    await expect.poll(() => cables(page)).toEqual(['b > reverb', 'reverb > out', 'synth > reverb']);
});

test('its line turns the whole song, in one step of undo, and its head says how loud that is', async ({ page }) => {
    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.005);
    await page.waitForTimeout(700);
    const full = await loudness(page);
    const said = page.locator('.arrangement-master__head output');
    await expect(said).toHaveText(/LUFS$/);
    const before = Number.parseFloat((await said.innerText()).replace('−', '-'));
    await pull(page, 28);
    await expect(gain(page)).toHaveAttribute('aria-valuenow', /^-2[0-4]/);
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeLessThan(full / 5);
    await expect.poll(async () => Number.parseFloat((await said.innerText()).replace('−', '-'))).toBeLessThan(before - 12);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(gain(page)).toHaveAttribute('aria-valuenow', '0');
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(full / 2);
    // As loud as it goes, it is held under the ceiling: 0.89 at the most.
    await pull(page, -40);
    await expect(gain(page)).toHaveAttribute('aria-valuenow', '24');
    await page.waitForTimeout(500);
    expect(await loudness(page)).toBeLessThan(0.9);
});

/** A sound file of so many seconds of one tone. */
function tone(seconds: number, hz: number): Buffer {
    const rate = 48_000;
    const frames = seconds * rate;
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0); wav.writeUInt32LE(36 + frames * 2, 4); wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
    wav.write('data', 36); wav.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(26_000 * Math.sin((2 * Math.PI * hz * i) / rate)), 44 + i * 2);
    return wav;
}

test('a finished song beside it is one press away, and is no part of the own one', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    const master = page.getByRole('group', { name: 'Master' });
    const chooser = page.waitForEvent('filechooser');
    await master.getByRole('button', { name: 'Compare with a finished song' }).click();
    await (await chooser).setFiles({ name: 'Finished.wav', mimeType: 'audio/wav', buffer: tone(10, 330) });
    const lane = page.getByRole('listitem', { name: 'Finished', exact: true });
    const own = page.getByRole('listitem', { name: /^one$/i });
    await expect(lane).toBeVisible({ timeout: 15_000 });
    await expect(lane).toHaveClass(/is-dimmed/);
    await expect(lane.getByRole('button', { name: /^(Mute|Solo)/ })).toHaveCount(0);
    await expect.poll(async () => (await cables(page)).filter((cable) => /^track-\d+ > master$/.test(cable))).toHaveLength(1);

    // With the own tracks muted, what is heard is the other: only once it is asked for.
    for (const name of ['one', 'two']) await page.getByRole('button', { name: `Mute ${name}` }).click();
    await page.locator('.oj-transport__play').click();
    await page.waitForTimeout(500);
    expect(await loudness(page)).toBeLessThan(0.002);
    const compare = master.getByRole('button', { name: 'Compare', exact: true });
    await compare.click();
    await expect(compare).toHaveAttribute('aria-pressed', 'true');
    await expect(own).toHaveClass(/is-dimmed/);
    await expect(lane).not.toHaveClass(/is-dimmed/);
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.1);
    // `C` goes back, and undo is of the last mute, not of this.
    await lane.locator('.arrangement-track__header').click({ position: { x: 100, y: 10 } });
    await page.keyboard.press('c');
    await expect(compare).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeLessThan(0.002);
    await page.keyboard.press('c');
    await expect(compare).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(page.getByRole('button', { name: 'Mute two' })).toHaveAttribute('aria-pressed', 'false');
    await expect(compare).toHaveAttribute('aria-pressed', 'true');
});
