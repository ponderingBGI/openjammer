import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { keyboardOn } from './helpers/keyboardOn';
import { askEngine, isRolling, showArrangement, showCanvas } from './journeys/coreSupport';

/**
 * One fader between two moods (`src/components/Nodes/drawn/MorphFader.tsx`):
 * add it, turn a dial, slide. With a real mouse, on the page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }>; wires: Map<string, string> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const edit = (page: Page, lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines), lines);
const holds = (page: Page, node: string, port: string) =>
    page.evaluate(([node, port]) => Number((window as unknown as Core).__ojCore.session.patch.nodes.get(node!)?.sets.get(port!) ?? NaN), [node, port]);
const wires = (page: Page) => page.evaluate(() => Object.fromEntries((window as unknown as Core).__ojCore.session.patch.wires));
const centre = async (page: Page, id: string, inside: string) => {
    const box = (await card(page, id).locator(inside).boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

/** The start song with a filter in it, and the fader added by its name. */
async function withFader(page: Page): Promise<void> {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect((await edit(page, ['node lp audio.filter cutoff=500', 'layout node lp place x=700 y=420'])).ok).toBe(true);
    await showCanvas(page);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('morph');
    await page.keyboard.press('Enter');
    await expect(card(page, 'morph')).toBeVisible();
}

async function pull(page: Page, id: string, inside: string, dx: number, dy = 0): Promise<void> {
    // What the fader turned glides to its place: a hand takes it there, not on the way.
    await expect
        .poll(async () => {
            const was = String(await centre(page, id, inside));
            await page.waitForTimeout(60);
            return String(await centre(page, id, inside)) === was;
        })
        .toBe(true);
    const [x, y] = await centre(page, id, inside);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up();
}

test('add it, turn a dial, slide: the dial goes from what it was to what it was turned to', async ({ page }) => {
    await withFader(page);
    const fader = card(page, 'morph').getByRole('slider', { name: 'morph fader' });
    await expect(fader).toHaveAttribute('aria-valuenow', '1');
    await expect(card(page, 'morph').getByText('Turn any dial', { exact: true })).toBeVisible();
    await expect(card(page, 'morph').getByRole('button', { name: 'Set the right end' })).toHaveAttribute('aria-pressed', 'true');

    await pull(page, 'lp', '[data-bead="0"] circle', 60);
    await expect.poll(async () => (await wires(page))['lp.cutoff']).toMatch(/^morph\.v\d+$/);
    expect(await holds(page, 'morph', 'a1')).toBe(500);
    await expect.poll(() => holds(page, 'morph', 'b1')).toBeGreaterThan(1500);
    await expect(card(page, 'morph').locator('[data-joined="lp.cutoff"]')).toHaveCount(1);
    await expect(card(page, 'morph').getByText('Turn any dial', { exact: true })).toHaveCount(0);

    // Slid to the left the filter is where it was, and the fader listens no more.
    const [bright] = await centre(page, 'lp', '[data-bead="0"] circle');
    await pull(page, 'morph', '.morph-fader__handle', -400);
    await expect.poll(() => holds(page, 'morph', 'at')).toBe(0);
    await expect.poll(async () => bright - (await centre(page, 'lp', '[data-bead="0"] circle'))[0]).toBeGreaterThan(50);
    await expect(card(page, 'morph').getByRole('button', { name: 'Set the right end' })).toHaveAttribute('aria-pressed', 'false');

    // The dial is still the hand's: it sets the end the fader is at.
    const end = await holds(page, 'morph', 'b1');
    await pull(page, 'lp', '[data-bead="0"] circle', -30);
    await expect.poll(() => holds(page, 'morph', 'a1')).toBeLessThan(450);
    expect(await holds(page, 'morph', 'b1')).toBe(end);

    // Undo goes back a gesture at a time: that turn, the slide, the dial that joined.
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'morph', 'a1')).toBe(500);
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'morph', 'at')).toBe(1);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await wires(page))['lp.cutoff']).toBeUndefined();
});

test('the plus at an end goes there and listens until it is pressed again, or Escape', async ({ page }) => {
    await withFader(page);
    const left = card(page, 'morph').getByRole('button', { name: 'Set the left end' });
    await left.click();
    await expect(left).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => holds(page, 'morph', 'at')).toBe(0);
    await left.click();
    await expect(left).toHaveAttribute('aria-pressed', 'false');
    await left.click();
    await page.keyboard.press('Escape');
    await expect(left).toHaveAttribute('aria-pressed', 'false');
    await pull(page, 'lp', '[data-bead="0"] circle', 40);
    await expect.poll(() => holds(page, 'lp', 'cutoff')).toBeGreaterThan(600);
    expect((await wires(page))['lp.cutoff']).toBeUndefined();
});

test('the arrow keys move it as finely as they say, and opened it has one socket to start a cable from', async ({ page }) => {
    await withFader(page);
    const fader = card(page, 'morph').getByRole('slider', { name: 'morph fader' });
    await fader.focus();
    await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => holds(page, 'morph', 'at')).toBe(0.99);
    await page.keyboard.press('Shift+ArrowLeft');
    await expect.poll(() => holds(page, 'morph', 'at')).toBe(0.98);
    await openCard(page, 'morph');
    await expect(card(page, 'morph').locator('[data-port-id^="v"]')).toHaveCount(1);
});

test('a cable pulled from a dial onto the fader joins it, and both ends hold what the dial was at', async ({ page }) => {
    await withFader(page);
    await page.keyboard.press('Escape');
    // One dial of the filter is held already, so that this one has to find a place of its own.
    expect((await edit(page, ['set morph.a1 1', 'set morph.b1 5', 'wire morph.v1 -> lp.resonance'])).ok).toBe(true);
    await expect(card(page, 'morph').locator('[data-joined="lp.resonance"]')).toHaveCount(1);
    await openCard(page, 'lp');
    const [x, y] = await centre(page, 'lp', '[data-port-id="cutoff"]');
    const [toX, toY] = await centre(page, 'morph', '.morph-fader');
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 20, y + 20, { steps: 4 });
    // The card has one socket to offer it, not one for each of its sixteen places.
    await expect.poll(() => card(page, 'morph').locator('[data-port-id^="v"]').count()).toBeLessThanOrEqual(2);
    await page.mouse.move(toX, toY, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await wires(page))['lp.cutoff']).toBe('morph.v2');
    expect((await wires(page))['lp.resonance']).toBe('morph.v1');
    expect([await holds(page, 'morph', 'a2'), await holds(page, 'morph', 'b2')]).toEqual([500, 500]);
});

test('slid while the song plays it leaves a line in the song, and then goes by itself with every dial it turns', async ({ page }) => {
    await withFader(page);
    await page.keyboard.press('Escape');
    expect((await edit(page, ['unwire out.audio', 'wire synth.audio -> lp.audio', 'wire lp.audio -> out.audio',
        'set morph.a1 300', 'set morph.b1 8000', 'set morph.log 1', 'set morph.at 0', 'wire morph.v1 -> lp.cutoff'])).ok).toBe(true);
    await showArrangement(page);
    await keyboardOn(page);
    await page.keyboard.press('z', { delay: 150 });
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    await page.keyboard.press('l');
    await page.locator('[data-surface-root="canvas"]').focus();
    await page.keyboard.press('Alt+0');
    await page.keyboard.press('Space');
    await expect.poll(() => isRolling(page)).toBe(true);

    const fader = card(page, 'morph').getByRole('slider', { name: 'morph fader' });
    // The canvas glides to where all cards are in sight.
    let [x, y] = [0, 0];
    await expect.poll(async () => {
        const before = `${x} ${y}`;
        [x, y] = await centre(page, 'morph', '.morph-fader__handle');
        return `${x} ${y}` === before;
    }, { intervals: [100] }).toBe(true);
    await page.mouse.move(x, y);
    await page.mouse.down();
    // For as long as a round of the loop, over and back.
    for (let i = 1; i <= 36; i++) {
        await page.mouse.move(x + 60 * Math.sin((i / 36) * Math.PI), y);
        await page.waitForTimeout(25);
    }
    await page.mouse.up();
    const tag = page.getByRole('button', { name: 'Put this movement in the song' });
    await expect(tag).toBeVisible();
    const box = (await tag.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => (await askEngine(page, 'song')).some((line) => / automation\b.*target="morph\.at"/.test(line))).toBe(true);
    await expect(page.getByRole('combobox', { name: /automation$/ }).locator('option:checked')).toHaveText('Fader');

    // Nobody holds it: the fader goes, and the filter's bead with it.
    await page.mouse.move(5, 200);
    const [faders, beads]: [number[], number[]] = [[], []];
    const reach = (all: number[]) => Math.max(...all) - Math.min(...all);
    await expect.poll(async () => {
        faders.push(Number(await fader.getAttribute('aria-valuenow')));
        beads.push((await centre(page, 'lp', '[data-bead="0"] circle'))[0]);
        return reach(faders) > 0.2 && reach(beads) > 10;
    }, { intervals: [60], timeout: 6_000 }).toBe(true);
});
