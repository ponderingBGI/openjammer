import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, needsPageCore } from './journeys/coreSupport';

/**
 * An effect is shaken out of its cable, which closes behind it, and laid on
 * another, which parts and runs through it (`src/components/Canvas/intoCable.ts`).
 */

needsPageCore();
test.use({ viewport: { width: 1440, height: 1000 } });

type Core = { __ojCore: { session: { patch: { wires: Map<string, string> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };

const edit = (page: Page, lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), lines);
const wires = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([to, from]) => `${from} -> ${to}`));
const card = async (page: Page, id: string) => (await page.locator(`[data-canvas-node-root="${id}"] .oj-node`).boundingBox())!;

/** Synth, reverb and speaker in a row, and a second synth into a filter below them. */
async function twoCables(page: Page): Promise<void> {
    await bootCore(page, { project: 'example' });
    const places = { keys: [0, 60], synth: [350, 60], verb: [680, 60], out: [1010, 60], two: [350, 270], tone: [1010, 270] };
    expect(await edit(page, ['node verb audio.reverb', 'unwire out.audio', 'wire synth.audio -> verb.audio', 'wire verb.audio -> out.audio'])).toBe(true);
    expect(await edit(page, ['node two instrument.synth', 'node tone audio.filter', 'wire two.audio -> tone.audio'])).toBe(true);
    expect(await edit(page, Object.entries(places).map(([id, [x, y]]) => `layout node ${id} place x=${x} y=${y}`))).toBe(true);
    // Each stands where it was put, and none has to step aside.
    const apart = async () => {
        const [synth, verb] = [await card(page, 'synth'), await card(page, 'verb')];
        return Math.round(verb.x - synth.x);
    };
    await expect.poll(apart).toBe(330);
}

/** Take a card by its head; the hand goes by so much from there each time. */
async function take(page: Page, id: string) {
    const box = await card(page, id);
    const from = { x: Math.round(box.x + box.width * 0.6), y: Math.round(box.y + 14) };
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    return (x: number, y: number, steps = 6) => page.mouse.move(from.x + x, from.y + y, { steps });
}

/** To and fro as quickly as a hand does it, also where the computer is slow: every place takes a picture's time. */
async function shake(hand: Awaited<ReturnType<typeof take>>): Promise<void> {
    for (const x of [50, -45, 50, -45]) await hand(x, 0, 3);
}

test('a shaken effect comes out of its cable, goes into another, and one undo puts it back', async ({ page }) => {
    await twoCables(page);
    const before = (await wires(page)).sort();
    const [stood, two, tone] = [await card(page, 'verb'), await card(page, 'two'), await card(page, 'tone')];
    const [x, y] = [(two.x + two.width + tone.x - stood.width) / 2 - stood.x, two.y - stood.y];
    const hand = await take(page, 'verb');
    await shake(hand);
    // At once over the cable below, where the hand rests: it is drawn in it already, and nothing is wired yet.
    await hand(x, y, 3);
    await expect(page.locator('.is-parted')).toHaveCount(1);
    await expect.poll(() => wires(page)).toContain('synth.audio -> out.audio');
    expect((await wires(page)).filter((wire) => wire.includes('verb'))).toEqual([]);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(expect.arrayContaining(['two.audio -> verb.audio', 'verb.audio -> tone.audio', 'synth.audio -> out.audio']));
    await expect(page.locator('.is-parted')).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await wires(page)).sort()).toEqual(before);
    await expect.poll(async () => Math.round((await card(page, 'verb')).x)).toBe(Math.round(stood.x));
});

test('a cable that is too short for it gets longer', async ({ page }) => {
    await twoCables(page);
    expect(await edit(page, ['node wah audio.filter', 'layout node wah place x=680 y=290'])).toBe(true);
    expect(await edit(page, ['layout set verb.x 630'])).toBe(true);
    await expect.poll(async () => (await card(page, 'wah')).width).toBeGreaterThan(0);
    const [synth, verb, wah] = [await card(page, 'synth'), await card(page, 'verb'), await card(page, 'wah')];
    const hand = await take(page, 'wah');
    await hand((synth.x + synth.width + verb.x - wah.width) / 2 - wah.x, synth.y - wah.y, 12);
    await expect(page.locator('.is-parted')).toHaveCount(1);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(expect.arrayContaining(['synth.audio -> wah.audio', 'wah.audio -> verb.audio']));
    await expect.poll(async () => {
        const [left, here, right] = [await card(page, 'synth'), await card(page, 'wah'), await card(page, 'verb')];
        return left.x + left.width < here.x && here.x + here.width < right.x;
    }).toBe(true);
});

test('a card that is moved, or no effect, keeps its cables', async ({ page }) => {
    await twoCables(page);
    const before = (await wires(page)).sort();
    let hand = await take(page, 'verb');
    for (const [x, y] of [[90, 40], [60, 160], [80, 150]] as const) await hand(x, y);
    await page.mouse.up();
    hand = await take(page, 'synth');
    await shake(hand);
    await hand(0, 0);
    await page.mouse.up();
    // The engine has answered everything there was to ask.
    expect(await edit(page, ['layout set keys.y 61'])).toBe(true);
    expect((await wires(page)).sort()).toEqual(before);
});
