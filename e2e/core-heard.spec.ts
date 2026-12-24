import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, showCanvas } from './journeys/coreSupport';

/**
 * What was just heard, kept with one press: the last phrase on an empty pad,
 * which plays it, and the last bars as a loop that stands on the canvas
 * (`drawn/SamplePads.tsx`, `drawn/HeardStrip.tsx`). With a real mouse, on the
 * page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean; reasons: string[] }>; request(line: string): Promise<{ ok: boolean; lines: { rest: string }[] }>; patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }>; wires: Map<string, string> } } } };
const edit = (page: Page, ...lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok, reasons }) => (ok ? 'ok' : reasons.join())), lines);
const card = (page: Page, id: string) => page.locator(id === 'out' ? '.speaker-node' : `[data-canvas-node-root="${id}"]`);
const sets = (page: Page, id: string) => page.evaluate((id) => Object.fromEntries((window as unknown as Core).__ojCore.session.patch.nodes.get(id)?.sets ?? []), id);
const rate = (page: Page) => page.evaluate(() => (window as unknown as { __ojWebCore: { context: AudioContext } }).__ojWebCore.context.sampleRate);
const frames = (page: Page, blob: string) => page.evaluate(async (hash) => {
    // A WAV of 32-bit floats, two channels: 44 bytes and 8 a frame.
    const answer = await (window as unknown as Core).__ojCore.session.request(`fetch ${hash}`);
    return (Number(answer.lines[0]!.rest.split(' ')[1]) - 44) / 8;
}, blob.split(':')[1]!);

async function still(page: Page, id: string) {
    let last = NaN;
    await expect.poll(async () => { const x = (await card(page, id).boundingBox())?.x ?? NaN; const same = x === last; last = x; return same; }, { intervals: [150] }).toBe(true);
}

test('the last phrase goes onto an empty pad with one press, and the pad plays it', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node pads audio.sampler', 'layout node pads place x=420 y=420')).toBe('ok');
    await showCanvas(page);
    await still(page, 'pads');
    const empty = card(page, 'pads').locator('[data-empty-pad]');
    await expect(empty).toBeVisible();

    // Play two notes on the synth, with the computer's keys.
    await card(page, 'keys').locator('[data-keys-mode], button').first().click().catch(() => {});
    await page.keyboard.press('2');
    for (const key of ['q', 'e']) {
        await page.keyboard.down(key);
        await page.waitForTimeout(250);
        await page.keyboard.up(key);
    }
    await expect.poll(() => loudness(page)).toBeLessThan(0.001);
    // It shows what it would take.
    await expect(empty.locator('.pads__wave')).toHaveAttribute('d', /\d/);
    await empty.click();
    await expect.poll(async () => (await sets(page, 'pads')).zone1).toMatch(/^blob:[0-9a-f]{64}:out-phrase\.wav$/);
    const { zone1, root1, pedal } = await sets(page, 'pads');
    expect([root1, pedal]).toEqual(['60', '1']);
    // From where the phrase begins to where it ends.
    const long = await frames(page, zone1!) / await rate(page);
    expect(long).toBeGreaterThan(0.4);
    expect(long).toBeLessThan(3);
    await expect(card(page, 'pads').locator('[data-pad="1"]')).toBeVisible();
    await expect(empty).toBeVisible();
    // It is not in the way of the keys: the pad itself is heard.
    expect(await edit(page, 'unwire out.audio', 'wire pads.audio -> out.audio')).toBe('ok');
    await card(page, 'pads').locator('[data-pad="1"]').click();
    await expect.poll(() => loudness(page), { intervals: [30] }).toBeGreaterThan(0.005);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
});

test('two bars of a beat stand on the canvas as a loop of exactly two bars', async ({ page }) => {
    await page.goto('/');
    await expect(card(page, 'out')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node clock ctl.transport bpm=241 autoplay=0', 'node beat note.steps beats=1 s1=36 s2=38 s3=36 s4=38 s5=36 s6=38 s7=36 s8=38', 'node kit audio.drums', 'wire beat.notes -> kit.notes', 'unwire out.audio', 'wire kit.audio -> out.audio')).toBe('ok');
    await showCanvas(page);
    await still(page, 'out');
    // Any press wakes the page's sound.
    await card(page, 'out').getByText('Speaker').first().click();
    await page.evaluate(() => (window as unknown as Core).__ojCore.session.request('transport clock play'));
    const strip = card(page, 'out').locator('[data-heard]');
    await expect.poll(async () => {
        const box = (await strip.boundingBox())!;
        // A bar and a half back from the last line, which is between now and a bar ago.
        await page.mouse.move(box.x + box.width * (1 - 2.05 / 9), box.y + box.height / 2);
        return strip.getAttribute('data-heard');
    }, { timeout: 20_000, intervals: [100] }).toBe('2');
    await page.mouse.down();
    await page.mouse.up();
    await expect.poll(() => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes].find(([, { kind }]) => kind === 'audio.sample')?.[0] ?? '')).not.toBe('');
    const id = await page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes].find(([, { kind }]) => kind === 'audio.sample')![0]);
    const { sample, loop } = await sets(page, id);
    expect(loop).toBe('2');
    // Two bars of four beats at 241 a minute, to the frame of either line.
    const exact = (2 * 4 * 60 * await rate(page)) / 241;
    expect(Math.abs(await frames(page, sample!) - exact)).toBeLessThan(1);
    await expect(card(page, id)).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect(card(page, id)).toHaveCount(0);
});
