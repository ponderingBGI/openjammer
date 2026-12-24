import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim } from './helpers/midi';
import { openCard } from './helpers/openCard';
import { showCanvas } from './journeys/coreSupport';

/**
 * Movement on a dial that is still the hand's (`ctl.sway`): a slow wave pulled
 * onto a filter. With a real mouse, on the page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }>; wires: Map<string, string> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const holds = (page: Page, node: string, port: string) =>
    page.evaluate(([node, port]) => Number((window as unknown as Core).__ojCore.session.patch.nodes.get(node!)?.sets.get(port!) ?? NaN), [node, port]);
const wire = (page: Page, to: string) => page.evaluate((to) => (window as unknown as Core).__ojCore.session.patch.wires.get(to), to);

/** What `read` gives stands still. */
async function still(page: Page, read: () => Promise<unknown>): Promise<void> {
    await expect.poll(async () => {
        const was = JSON.stringify(await read());
        await page.waitForTimeout(120);
        return JSON.stringify(await read()) === was;
    }).toBe(true);
}

test('a wave pulled onto a filter swings it around where the hand has it', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    for (const name of ['filter', 'lfo']) {
        await page.keyboard.press('Control+k');
        await page.keyboard.type(name);
        await page.keyboard.press('Enter');
        await expect(card(page, name)).toBeVisible();
    }
    expect((await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(['set filter.cutoff 600', 'set lfo.rate 2']))).ok).toBe(true);
    // The new card has landed, and the filter is drawn where it was set.
    await still(page, () => card(page, 'lfo').boundingBox());
    await still(page, () => card(page, 'filter').locator('[data-bead="0"]').getAttribute('transform'));

    // Let go anywhere on the card, it goes to the cutoff. There is no card between.
    const jack = (await card(page, 'lfo').locator('[data-port-id="value"]').last().boundingBox())!;
    const box = (await card(page, 'filter').boundingBox())!;
    await page.mouse.move(jack.x + jack.width / 2, jack.y + jack.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => wire(page, 'filter.cutoff')).toBe('lfo-sway.move');
    await expect(card(page, 'lfo-sway')).toHaveCount(0);
    expect(await holds(page, 'filter', 'cutoff')).toBe(600);

    // The filter is drawn moving, and its bead stays with the hand.
    const [line, bead] = [card(page, 'filter').locator('[data-part="line"]'), card(page, 'filter').locator('[data-bead="0"]')];
    const [curve, at] = [await line.getAttribute('d'), await bead.getAttribute('transform')];
    await expect.poll(() => line.getAttribute('d')).not.toBe(curve);
    expect(await bead.getAttribute('transform')).toBe(at);

    // How far it swings is pulled at the dial.
    await openCard(page, 'filter');
    const band = card(page, 'filter').getByRole('slider', { name: 'Cutoff, movement' });
    await expect(band).toHaveAttribute('aria-valuenow', '30');
    const [x, y] = await band.evaluate((path) => {
        const arc = path as unknown as SVGPathElement;
        const middle = arc.getPointAtLength(arc.getTotalLength() / 2).matrixTransform(arc.getScreenCTM()!);
        return [middle.x, middle.y] as const;
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y - 30, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => holds(page, 'lfo-sway', 'depth')).toBeGreaterThan(0.5);
    expect(await holds(page, 'filter', 'cutoff')).toBe(600);

    // The dial still turns.
    const dial = (await card(page, 'filter').getByRole('slider', { name: 'Cutoff', exact: true }).boundingBox())!;
    await page.mouse.move(dial.x + dial.width / 2, dial.y + dial.height / 2);
    await page.mouse.down();
    await page.mouse.move(dial.x + dial.width / 2, dial.y + dial.height / 2 + 30, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => holds(page, 'filter', 'cutoff')).toBeLessThan(300);

    // A step of undo each: the turn, the pull, the cable with all that came with it.
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'filter', 'cutoff')).toBe(600);
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'lfo-sway', 'depth')).toBe(0.3);
    await page.keyboard.press('Control+z');
    await expect.poll(() => wire(page, 'filter.cutoff')).toBeUndefined();
    await expect.poll(() => holds(page, 'lfo-sway', 'depth')).toBeNaN();
});

test('a wave swings a dial around where a fader of a device has it', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    const slide = (to: number) => page.evaluate((to) => (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi.send([0xb0, 14, to]), to);
    /** What an output gives now, read off the engine. */
    const gives = (ref: string) => page.evaluate((ref) => {
        const { session } = (window as unknown as { __ojCore: { session: { watch(ref: string): unknown; values: Map<string, string> } } }).__ojCore;
        void session.watch(ref);
        return Number(session.values.get(ref));
    }, ref);
    // Room for the opened card and the wave above the timeline.
    await page.setViewportSize({ width: 1440, height: 1400 });
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    // A click: a browser plays nothing before one.
    await page.mouse.click(5, 450);
    // A device that was there before the page comes with its first word.
    await slide(127);
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');
    await page.keyboard.press('Control+k');
    await page.keyboard.type('lfo');
    await page.keyboard.press('Enter');
    await expect(card(page, 'lfo')).toBeVisible();
    await showCanvas(page);
    await openCard(page, 'synth');
    const dial = card(page, 'synth').getByRole('slider', { name: 'Level', exact: true });
    await still(page, async () => [await card(page, 'lfo').boundingBox(), await dial.boundingBox()]);

    // Pulled onto the dial, the wave stands beside the fader's cable.
    const jack = (await card(page, 'lfo').locator('[data-port-id="value"]').last().boundingBox())!;
    await page.mouse.move(jack.x + jack.width / 2, jack.y + jack.height / 2);
    await page.mouse.down();
    await page.mouse.move(jack.x, jack.y + 60, { steps: 4 });
    await still(page, () => dial.boundingBox());
    const box = (await dial.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect.poll(() => wire(page, 'synth.level')).toBe('lfo-sway.move');
    expect(await wire(page, 'lfo-sway.at')).toBe('keys.f1');
    await expect(card(page, 'synth').getByRole('slider', { name: 'Level, movement' })).toHaveAttribute('aria-valuenow', '30');

    // The dial goes with the fader, and not with the wave.
    const at = async () => Number(await dial.getAttribute('aria-valuenow'));
    await slide(100);
    await slide(50);
    await expect.poll(() => gives('keys.f1')).toBeCloseTo(0.5, 2);
    await expect.poll(at).toBeCloseTo(0.5, 2);
    const by = await gives('lfo-sway.move');
    await expect.poll(async () => Math.abs((await gives('lfo-sway.move')) - by)).toBeGreaterThan(0.05);
    expect(await at()).toBeCloseTo(0.5, 2);

    // Turned on the screen, it turns what the fader turns.
    await dial.focus();
    await page.keyboard.press('ArrowUp');
    await expect.poll(() => gives('keys.f1')).toBeGreaterThan(0.505);

    // The wave taken away, the fader has the dial alone again.
    await page.keyboard.press('Control+z');
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');
    expect(await wire(page, 'lfo-sway.at')).toBeUndefined();
});
