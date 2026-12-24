import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness, showCanvas } from './journeys/coreSupport';
import { keyboardOn } from './helpers/keyboardOn';

/**
 * A step sequencer is drawn in by hand (`src/components/Nodes/drawn/StepGrid.tsx`)
 * and plays what is there from the moment it is added, once Play is pressed.
 * With a real mouse, on the page's own engine.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }>; wires: Map<string, string> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const step = (page: Page, n: number) => card(page, 'steps').locator(`[data-step="${n}"]`);
const wires = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([to, from]) => `${from} -> ${to}`));
/** What the steps hold, as the engine has it. */
const holds = (page: Page) => page.evaluate(() => {
    const sets = (window as unknown as Core).__ojCore.session.patch.nodes.get('steps')?.sets;
    return Array.from({ length: 8 }, (_, i) => Number(sets?.get(`s${i + 1}`)));
});
const middle = async (page: Page, n: number) => {
    const box = (await step(page, n).locator('.step-grid__column').boundingBox())!;
    return [box.x + box.width / 2, box.y + box.height / 2] as const;
};

/** Add it as a person does: right click, its name, Enter. */
async function add(page: Page, word: string, id: string): Promise<void> {
    await page.goto('/');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    await page.mouse.click(640, 560, { button: 'right' });
    await page.keyboard.type(word);
    await expect(page.getByRole('listbox', { name: 'Commands' }).getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(card(page, id)).toBeVisible();
    // The canvas goes to it, to the side or up and down.
    let last = '';
    await expect.poll(async () => { const { x, y } = (await card(page, id).boundingBox())!; const at = `${x} ${y}`; const still = at === last; last = at; return still; }, { intervals: [150] }).toBe(true);
}

const PATTERN = [57, -1, 64, 60, -1, 67, 64, 60];

test('a sequencer that is added is silent, and plays its pattern through the synth once Play is pressed', async ({ page }) => {
    await add(page, 'sequencer', 'steps');
    expect(await holds(page)).toEqual(PATTERN);
    await page.waitForTimeout(600);
    expect(await loudness(page)).toBeLessThan(0.001);
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    // The step that sounds is lit, and it goes on.
    const lit = () => card(page, 'steps').locator('.is-playing').getAttribute('data-step').catch(() => null);
    const seen = new Set<string | null>();
    await expect.poll(async () => { seen.add(await lit()); return seen.size; }, { intervals: [40] }).toBeGreaterThan(4);
});

test('steps are drawn by hand: a press, a pull and a sweep, each one undo', async ({ page }) => {
    await add(page, 'sequencer', 'steps');
    const before = (await card(page, 'steps').boundingBox())!;
    // Across four steps at one height: one note on each, one undo.
    const [x, y] = await middle(page, 2);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move((await middle(page, 5))[0], y, { steps: 3 });
    await expect(card(page, 'steps').locator('.step-grid__reads')).toHaveText(/^[A-G]#?\d$/);
    await page.mouse.up();
    await expect.poll(async () => { const drawn = (await holds(page)).slice(1, 5); return drawn[0]! > 0 && drawn.every((key) => key === drawn[0]); }).toBe(true);
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page)).toEqual(PATTERN);
    // A press on a note silences it, and the card neither moved nor opened.
    const note = (await step(page, 1).locator('.step-grid__note').boundingBox())!;
    await page.mouse.click(note.x + note.width / 2, note.y + note.height / 2);
    await expect.poll(async () => (await holds(page))[0]).toBe(-1);
    expect(await card(page, 'steps').boundingBox()).toEqual(before);
    // By the keys: it comes back as it was, goes up, and the next one is silenced.
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Shift+ArrowUp');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Delete');
    await expect.poll(() => holds(page)).toEqual([69, -1, -1, 60, -1, 67, 64, 60]);
    await expect(card(page, 'steps')).toBeVisible();
});

test('an arpeggiator goes between the keyboard and the synth, and plays held keys with no song', async ({ page }) => {
    await add(page, 'arpeggiator', 'arp');
    await keyboardOn(page);
    const now = await wires(page);
    expect(now).toContain('keys.notes -> arp.notes');
    expect(now).toContain('arp.notes -> synth.notes');
    expect(now).not.toContain('keys.notes -> synth.notes');
    await page.keyboard.down('z');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    await page.keyboard.up('z');
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toContain('keys.notes -> synth.notes');
});
