import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * Cables that show what travels in them, and two cards that join when they
 * are brought together (`src/components/Canvas/LiveCable.tsx`, `leanIn.ts`),
 * on the page's own engine and the patch the app starts with. Named
 * `*.core.spec.ts` so that Firefox and WebKit run it too (`journeys.yml`).
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
/** The sound cable: the synth into the speakers. */
const sound = (page: Page) => page.locator('.oj-cable.oj-cable--audio').first();

async function open(page: Page): Promise<void> {
    await page.goto('/?core=web');
    for (const id of ['keys', 'synth', 'out']) await expect(card(page, id)).toBeVisible({ timeout: 30_000 });
    // The cards have come to rest, and the cables with them.
    await expect.poll(() => changes(sound(page), 12), { timeout: 20_000 }).toBe(1);
}

/** How many shapes a cable has in so many drawn frames: a browser in CI may draw only a few a second. */
const changes = (cable: Locator, frames: number) =>
    cable.evaluate(async (path, frames) => {
        const shapes = new Set<string>();
        for (let frame = 0; frame < frames; frame++) {
            shapes.add(path.getAttribute('d')!);
            await new Promise(requestAnimationFrame);
        }
        return shapes.size;
    }, frames);

type Core = { __ojCore: { session: { patch: { wires: Map<string, string> }; request(line: string): Promise<unknown> } } };
const wires = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([input, output]) => `${output} -> ${input}`).sort());
const ask = (page: Page, line: string) => page.evaluate((line) => (window as unknown as Core).__ojCore.session.request(line), line);

/** Take a card by its head and bring it somewhere, in the hand until `drop`. */
async function carry(page: Page, id: string, by: [number, number]) {
    const box = (await card(page, id).locator('> *').first().boundingBox())!;
    const [x, y] = [box.x + 60, box.y + 14];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by[0], y + by[1], { steps: 8 });
}

test('a cable moves while sound is in it, and is still again after', async ({ page }) => {
    await open(page);
    const rest = await sound(page).getAttribute('d');
    await page.keyboard.down('KeyZ');
    await expect.poll(() => changes(sound(page), 18), { timeout: 10_000 }).toBeGreaterThan(5);
    await page.keyboard.up('KeyZ');
    await expect.poll(() => changes(sound(page), 12), { timeout: 10_000 }).toBe(1);
    expect(await sound(page).getAttribute('d')).toBe(rest);
});

test('the sound that comes out of a group is in its cable, outside and inside', async ({ page }) => {
    await open(page);
    await ask(page, 'group group.1 g synth');
    await expect.poll(() => wires(page)).toContain('g.audio -> out.audio');
    await page.keyboard.down('KeyZ');
    const signal = () => page.locator('.oj-cable-group').filter({ has: page.locator('.oj-cable--audio') }).first()
        .evaluate((cable) => Number(getComputedStyle(cable).getPropertyValue('--oj-cable-signal')) || 0);
    await expect.poll(signal, { timeout: 10_000 }).toBeGreaterThan(0.1);
    await card(page, 'g').locator('.porthole').click();
    await expect(card(page, 'g/synth')).toBeVisible();
    await expect.poll(signal, { timeout: 10_000 }).toBeGreaterThan(0.1);
    await page.keyboard.up('KeyZ');
    await expect.poll(signal, { timeout: 10_000 }).toBe(0);
});

test('with reduced motion a cable keeps its shape while sound is in it, and still shows that there is some', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    const group = page.locator('.oj-cable-group').filter({ has: page.locator('.oj-cable--audio') }).first();
    const signal = () => group.evaluate((cable) => Number(getComputedStyle(cable).getPropertyValue('--oj-cable-signal')) || 0);
    expect(await signal()).toBe(0);
    await page.keyboard.down('KeyZ');
    await expect.poll(signal, { timeout: 10_000 }).toBeGreaterThan(0.1);
    expect(await changes(sound(page), 24)).toBe(1);
    await page.keyboard.up('KeyZ');
    await expect.poll(signal, { timeout: 10_000 }).toBe(0);
});

test('two cards brought together are joined when let go, as one step of undo', async ({ page }) => {
    await open(page);
    const before = await wires(page);
    for (const input of ['synth.notes', 'synth.bend', 'synth.sustain']) await ask(page, `unwire ${input}`);
    await expect.poll(() => wires(page)).toEqual(['synth.audio -> out.audio']);

    const place = () => card(page, 'keys').evaluate((node) => (node as HTMLElement).style.transform);
    const from = await place();

    // Near, and away again: nothing is joined.
    await carry(page, 'keys', [5, 5]);
    await expect(page.locator('.oj-cable.oj-cable--control')).not.toHaveCount(0);
    const { x, y } = (await card(page, 'keys').locator('> *').first().boundingBox())!;
    await page.mouse.move(x - 150, y + 100, { steps: 8 });
    await expect(page.locator('.oj-cable.oj-cable--control')).toHaveCount(0);
    await page.mouse.up();
    expect(await wires(page)).toEqual(['synth.audio -> out.audio']);
    await page.keyboard.press('Control+z');
    await expect.poll(place).toBe(from);

    await carry(page, 'keys', [5, 5]);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(before);
    expect(await place()).not.toBe(from);
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toEqual(['synth.audio -> out.audio']);
    await expect.poll(place).toBe(from);
});

test('a card that has its cables is moved about and joins nothing', async ({ page }) => {
    await open(page);
    const before = await wires(page);
    await carry(page, 'synth', [30, 60]);
    await carry(page, 'synth', [-20, -10]);
    await page.mouse.up();
    expect(await wires(page)).toEqual(before);
});

test('a cable pulled out and let go on paper is out, and a miss takes nothing out', async ({ page }) => {
    await open(page);
    const before = await wires(page);
    const cables = page.locator('.oj-cable.oj-cable--audio');
    const socket = (await card(page, 'out').locator('[data-port-id]').first().boundingBox())!;
    const [x, y] = [socket.x + socket.width / 2, socket.y + socket.height / 2];
    const pull = async (to: [number, number]) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(...to, { steps: 8 });
        await expect(page.locator('.oj-cable.is-temp')).toHaveCount(1);
        await page.mouse.up();
        await expect(page.locator('.oj-cable.is-temp')).toHaveCount(0);
    };

    // Beside its socket, and on another card: it goes back in.
    await pull([x - 30, y]);
    const synth = (await card(page, 'synth').locator('> *').first().boundingBox())!;
    await pull([synth.x + synth.width / 2, synth.y + 14]);
    await expect(cables).toHaveCount(1);
    expect(await wires(page)).toEqual(before);

    await pull([x - 120, y - 150]);
    await expect(cables).toHaveCount(0);
    await expect.poll(() => wires(page)).toEqual(before.filter((wire) => !wire.endsWith('-> out.audio')));
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toEqual(before);
    await expect(cables).toHaveCount(1);

    // The keyboard's cable is three wires and one cable to the eye: all of it comes out, and back in.
    const notes = page.locator('.oj-bundle:not(.is-temp)');
    await expect(notes).toHaveCount(1);
    const input = (await card(page, 'synth').locator('[data-port-id]').first().boundingBox())!;
    await page.mouse.move(input.x + input.width / 2, input.y + input.height / 2);
    await page.mouse.down();
    await page.mouse.move(input.x - 60, input.y + 200, { steps: 8 });
    await expect(page.locator('.oj-bundle.is-temp')).toHaveCount(1);
    await expect(notes).toHaveCount(0);
    // The drag marks no text: WebKit lays the accent over everything between two marked words.
    expect(await page.evaluate(() => getSelection()!.toString())).toBe('');
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(['synth.audio -> out.audio']);
    await expect(notes).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toEqual(before);
    await expect(notes).toHaveCount(1);
});
