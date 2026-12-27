import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { showCanvas } from './journeys/coreSupport';

/**
 * A cable is let go anywhere on a card and goes where it fits, and is seen to
 * before (`src/components/Nodes/landing.ts`). With a real mouse, on the
 * page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { patch: { nodes: Map<string, unknown>; wires: Map<string, string> }; request(line: string): Promise<{ ok: boolean }> } } };
const wires = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([to, from]) => `${from} -> ${to}`).sort());
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"] .oj-node`).first();
const socket = (page: Page, node: string, port: string) => page.locator(`.oj-port[data-node-id="${node}"][data-port-id="${port}"]`);
const aimed = (page: Page) => page.locator('[data-port-aimed]').evaluateAll((all) => all.map((one) => `${(one as HTMLElement).dataset.nodeId}.${(one as HTMLElement).dataset.portId}`));

/** The page with these lines and no others, the cards beside each other. */
async function patch(page: Page, ...lines: string[]): Promise<void> {
    await page.goto('/?core=web');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    await page.evaluate(async (lines) => {
        const { session } = (window as unknown as Core).__ojCore;
        for (const id of [...session.patch.nodes.keys()]) await session.request(`del ${id}`);
        for (const line of lines) if (!(await session.request(line)).ok) throw new Error(line);
    }, lines.flatMap((line, at) => (line.startsWith('node ') ? [line, `layout node ${line.split(' ')[1]} place x=${20 + at * 420} y=40`] : [line])));
    await page.waitForTimeout(500);
}

/** Pull a cable from a socket to a card's name, and hold it there. */
async function carry(page: Page, node: string, port: string, to: string): Promise<void> {
    await socket(page, node, port).hover();
    await page.mouse.down();
    const box = (await card(page, to).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 16, { steps: 8 });
}

test('notes let go on the name of an instrument go into its notes, and nothing on its card moves', async ({ page }) => {
    await patch(page, 'node m midi.in', 'node s audio.string');
    await expect(socket(page, 's', 'notes')).toBeVisible();
    const before = await card(page, 's').boundingBox();
    await carry(page, 'm', 'notes', 's');
    await expect.poll(() => aimed(page)).toEqual(['s.notes']);
    await page.waitForTimeout(300);
    expect(await card(page, 's').boundingBox()).toEqual(before);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(['m.notes -> s.notes']);
    expect(await card(page, 's').boundingBox()).toEqual(before);
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toEqual([]);
});

test('a card with nothing for the cable refuses it, and the cable goes', async ({ page }) => {
    await patch(page, 'node k keys.in', 'node fx audio.filter');
    await carry(page, 'k', 'notes', 'fx');
    expect(await aimed(page)).toEqual([]);
    await page.mouse.up();
    await expect(card(page, 'fx')).toHaveClass(/deletion-attempted/);
    await expect(card(page, 'fx')).not.toHaveClass(/deletion-attempted/);
    await expect(page.locator('.is-connecting')).toHaveCount(0);
    expect(await wires(page)).toEqual([]);
});

test('from an input backwards, and into a group', async ({ page }) => {
    await patch(page, 'node m midi.in', 'node s audio.poly', 'node fx audio.filter');
    await carry(page, 's', 'notes', 'm');
    await expect.poll(() => aimed(page)).toEqual(['m.notes']);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(['m.notes -> s.notes']);
    // The filter in a group: its sound is the group's.
    await page.evaluate(async () => {
        const { session } = (window as unknown as Core).__ojCore;
        for (const line of ['wire s.audio -> fx.audio', 'group group.1 g fx', 'layout set g.x 860', 'layout set g.y 40']) await session.request(line);
        await session.request('unwire g.audio');
    });
    await expect(card(page, 'g')).toBeVisible();
    await page.waitForTimeout(500);
    await carry(page, 's', 'audio', 'g');
    await expect.poll(() => aimed(page)).toEqual(['g.audio']);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toContain('s.audio -> g.audio');
});

test('a cable of several wires shows where it goes too, and is moved there', async ({ page }) => {
    await patch(page, 'node k keys.in', 'node s audio.poly', 'node two audio.string', 'wire k.notes -> s.notes', 'wire k.sustain -> s.sustain');
    await carry(page, 's', 'notes', 'two');
    await expect.poll(async () => (await aimed(page)).sort()).toEqual(['two.notes', 'two.pedal']);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(['k.notes -> two.notes', 'k.sustain -> two.pedal']);
});

test('a double click on the paper adds a card there, and one on a card asks nothing', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    const field = page.getByRole('combobox', { name: 'Say what you want' });
    await card(page, 'synth').locator('.oj-node__title').dblclick();
    await expect(field).toHaveCount(0);
    await page.keyboard.press('Escape');
    await page.mouse.dblclick(300, 560);
    await expect(field).toBeFocused();
    await page.keyboard.type('tremolo');
    await expect(page.getByRole('listbox', { name: 'Found' }).getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(card(page, 'tremolo')).toBeVisible();
});

test('after the first Play, undo takes back the card that was added, and the song plays on', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    await page.mouse.click(640, 560, { button: 'right' });
    await page.keyboard.type('guitar');
    await expect(page.getByRole('listbox', { name: 'Found' }).getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(card(page, 'acoustic-guitar')).toBeVisible();
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => wires(page)).toContain('track-1.notes -> acoustic-guitar.notes');
    await page.keyboard.press('Control+z');
    await expect(card(page, 'acoustic-guitar')).toHaveCount(0);
    expect(await wires(page)).toEqual(expect.arrayContaining(['keys.notes -> track-1.input', 'track-1.notes -> synth.notes']));
    await expect(page.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
});
