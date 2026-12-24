import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/** A song of any size is seen whole, however the canvas is zoomed: 150 cards, as somebody's live set has. */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');
test.use({ viewport: { width: 1512, height: 912 } });

const [ACROSS, DOWN] = [6020, 11620];
type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean; reasons?: string[] }> } } };
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const zoom = (page: Page) => page.locator('.node-canvas-content').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);

async function largeSong(page: Page): Promise<void> {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const said = await page.evaluate(async ([across, down]) => {
        const { session } = (window as unknown as Core).__ojCore;
        const all = Array.from({ length: 150 }, (_, i) => i);
        const made = await session.edit(all.map((i) => `node n${i} ${i % 3 ? 'audio.reverb' : 'instrument.synth'}`));
        const placed = await session.edit(all.map((i) => `layout node n${i} place x=${Math.round(((i % 10) * (across! - 300)) / 9)} y=${Math.round((Math.floor(i / 10) * (down! - 260)) / 14)}`));
        return [made.ok, placed.ok];
    }, [ACROSS, DOWN]);
    expect(said).toEqual([true, true]);
    await expect(page.locator('[data-canvas-node-root^="n"]')).toHaveCount(150);
}

/** Both far corners between the bar at the top and what lies at the bottom. */
async function seenWhole(page: Page): Promise<boolean> {
    const [first, last] = [(await card(page, 'n0').boundingBox())!, (await card(page, 'n149').boundingBox())!];
    const foot = (await page.locator('.arrangement-surface').boundingBox())?.y ?? 912;
    return first.x >= 0 && first.y >= 40 && last.x + last.width <= 1512 && last.y + last.height <= foot;
}

/** The zoom once the flight there is over: all is in sight a little before that. */
async function landed(page: Page): Promise<number> {
    await expect(page.locator('.node-canvas-content[data-flying]')).toHaveCount(0);
    return zoom(page);
}

test('Alt+0, the keys and a pinch all go out until the whole of a large song is seen, over the timeline', async ({ page }) => {
    await largeSong(page);
    await expect(page.locator('.arrangement-surface')).toBeVisible();
    await page.mouse.move(760, 300);

    await page.keyboard.press('Alt+0');
    await expect.poll(() => seenWhole(page)).toBe(true);
    const whole = await landed(page);
    expect(whole).toBeLessThan(0.1);

    // In again, and out by the keys, further than that, also while the timeline has them.
    await page.locator('.arrangement-surface').click({ position: { x: 700, y: 300 } });
    await page.keyboard.press('Alt+=');
    await expect.poll(() => zoom(page)).toBeGreaterThan(whole);
    for (let turn = 0; turn < 5; turn++) await page.keyboard.press('Alt+-');
    await expect.poll(() => zoom(page)).toBeLessThan(whole * 0.8);

    // And by a pinch, from near by: past what was the end of it, and not yet at the songs.
    await page.keyboard.press('Alt+0');
    await expect.poll(() => zoom(page)).toBeCloseTo(whole, 3);
    await page.mouse.move(760, 300);
    await page.keyboard.down('Control');
    for (let turn = 0; turn < 10; turn++) await page.mouse.wheel(0, -60);
    await expect.poll(() => zoom(page)).toBeGreaterThan(whole * 2);
    for (let turn = 0; turn < 40 && (await zoom(page)) > whole; turn++) await page.mouse.wheel(0, 60);
    await page.keyboard.up('Control');
    expect(await zoom(page)).toBeLessThanOrEqual(whole);
    await expect(page.locator('.songs')).toHaveCount(0);
});

test('the cards are walked to by Tab as tiles too', async ({ page }) => {
    await largeSong(page);
    await page.mouse.move(760, 300);
    await page.keyboard.press('Alt+0');
    await expect(page.locator('.far-card').first()).toBeVisible();
    const socketsOf = () => page.evaluate(() => document.activeElement?.closest('.oj-port')?.getAttribute('data-node-id') ?? null);
    const come = new Set<string>();
    await page.keyboard.press('Shift+Tab');
    for (let turn = 0; turn < 80 && come.size < 2; turn++) {
        await page.keyboard.press('Tab');
        const node = await socketsOf();
        if (node) come.add(node);
    }
    expect(come.size).toBe(2);
    // A press ends the walk.
    await page.mouse.click(760, 60);
    await expect(page.locator('html[data-walking]')).toHaveCount(0);
});

test('a tile lies where its card does, also where that stepped aside for the one beside it', async ({ page }) => {
    await largeSong(page);
    const left = async (id: string) => (await card(page, id).locator('.oj-node').boundingBox())!.x;
    await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(['layout node n1 place x=150 y=0', 'layout node n149 place x=5520 y=11360']));
    await page.mouse.move(760, 300);
    await page.keyboard.press('Alt+0');
    await expect(page.locator('.far-card').first()).toBeVisible();
    // It was put on the edge of the first, and is beside it.
    const wide = async () => ((await left('n1')) - (await left('n0'))) / (await zoom(page));
    await expect.poll(wide).toBeGreaterThan(200);
    const astray = () => page.evaluate(() => {
        const at = (one: Element) => { const { left, top } = one.getBoundingClientRect(); return { left, top }; };
        const tiles = [...document.querySelectorAll('.far-card')].map(at);
        return [...document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')].filter((root) => {
            const { left, top } = at(root.querySelector('.oj-node')!);
            return !tiles.some((tile) => Math.abs(tile.left - left) < 1 && Math.abs(tile.top - top) < 1);
        }).map((root) => root.dataset.canvasNodeRoot);
    });
    await expect.poll(astray).toEqual([]);
    await expect.poll(() => seenWhole(page)).toBe(true);
});

test('from far away a card is a tile: it is carried by any part of it, pressed you fly to it, and Alt+0 twice comes back', async ({ page }) => {
    await largeSong(page);
    await page.mouse.move(760, 300);
    await page.keyboard.press('Alt+0');
    await expect.poll(() => seenWhole(page)).toBe(true);
    const whole = await landed(page);
    const tiles = page.locator('.far-card');
    await expect(tiles).toHaveCount(await page.locator('[data-canvas-node-root]').count());
    // Names that can be read, none on another, and none on a card that is not its own.
    const names = await page.locator('.far-card__name').evaluateAll((all) => all.map((one) => { const { left, right, top, bottom } = one.getBoundingClientRect(); return { left, right, top, bottom }; }));
    expect(names.length).toBeGreaterThan(20);
    for (const { top, bottom } of names) expect(bottom - top).toBeGreaterThan(10);
    expect(names.filter((a, i) => names.some((b, j) => j > i && a.left < b.right && b.left < a.right && a.top < b.bottom - 1 && b.top < a.bottom - 1))).toEqual([]);
    expect(await page.evaluate(() => [...document.querySelectorAll('.far-card__name')].filter((name) => {
        const a = name.getBoundingClientRect();
        return [...document.querySelectorAll('.far-card')].some((other) => {
            const b = other.getBoundingClientRect();
            return !other.contains(name) && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
        });
    }).map((name) => name.textContent))).toEqual([]);

    // Its lower edge, which is no handle near by.
    const box = () => card(page, 'n77').locator('.oj-node').boundingBox();
    const at = (await box())!;
    const [x, y] = [at.x + at.width / 2, at.y + at.height - 1];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 60, y, { steps: 5 });
    await page.mouse.up();
    expect((await box())!.x - at.x).toBeCloseTo(60, 0);
    expect(await zoom(page)).toBeCloseTo(whole, 4);

    // On the way there the card itself is drawn from the beginning, and all others stay tiles.
    const flight = await page.evaluateHandle(() => {
        const content = document.querySelector<HTMLElement>('.node-canvas-content')!;
        const seen: Array<{ far?: string; tiles: number; opens: boolean }> = [];
        new MutationObserver(() => {
            if (content.hasAttribute('data-flying')) seen.push({ far: content.dataset.far, tiles: document.querySelectorAll('.far-card').length, opens: document.querySelector<HTMLElement>('[data-canvas-node-root="n77"]')!.dataset.afar !== 'tile' });
        }).observe(content, { attributes: true, attributeFilter: ['style'] });
        return seen;
    });
    await page.mouse.click(x + 60, y);
    await expect.poll(() => zoom(page)).toBe(1);
    await expect(tiles).toHaveCount(0);
    const seen = await flight.jsonValue();
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.every((one) => one.opens && one.tiles > 150)).toBe(true);
    expect(new Set(seen.map((one) => one.far)).size).toBeLessThanOrEqual(2);
    await expect(page.locator('.node-canvas-content[data-flying], [data-afar]')).toHaveCount(0);
    await expect(card(page, 'n77').locator('.oj-node__header')).toBeInViewport({ ratio: 1 });

    const here = await page.locator('.node-canvas-content').evaluate((el) => getComputedStyle(el).transform);
    await page.keyboard.press('Alt+0');
    await expect.poll(() => zoom(page)).toBeLessThan(0.1);
    await expect.poll(() => seenWhole(page)).toBe(true);
    await landed(page);
    await page.keyboard.press('Alt+0');
    await expect.poll(() => page.locator('.node-canvas-content').evaluate((el) => getComputedStyle(el).transform)).toBe(here);
});

test('tidied up, a tall song fits the window and is seen several times larger, and one Ctrl+Z puts every card back', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    // Twenty instruments with two effects each, one under the other, beside the three cards that are there.
    const made = await page.evaluate(async () => {
        const { session } = (window as unknown as Core).__ojCore;
        const all = Array.from({ length: 60 }, (_, i) => i);
        const said = [
            await session.edit(all.map((i) => `node n${i} ${i % 3 ? 'audio.reverb' : 'instrument.synth'}`)),
            await session.edit(all.map((i) => `layout node n${i} place x=${2000 + (i % 3) * 400} y=${Math.floor(i / 3) * 400}`)),
            await session.edit(all.filter((i) => i % 3).map((i) => `wire n${i - 1}.audio -> n${i}.audio`)),
        ];
        return said.map(({ ok }) => ok);
    });
    expect(made).toEqual([true, true, true]);
    await expect(page.locator('[data-canvas-node-root^="n"]')).toHaveCount(60);
    const places = () => page.evaluate(() => [...document.querySelectorAll<HTMLElement>('[data-canvas-node-root]')].map((root) => {
        const { left, top, right, bottom } = root.getBoundingClientRect();
        return { id: root.dataset.canvasNodeRoot!, left, top, right, bottom };
    }));
    const inSight = async () => {
        const foot = (await page.locator('.arrangement-surface').boundingBox())?.y ?? 912;
        return (await places()).every(({ left, top, right, bottom }) => left >= 0 && top >= 0 && right <= 1512 && bottom <= foot);
    };
    await page.mouse.move(760, 300);
    await page.keyboard.press('Alt+0');
    await expect.poll(inSight).toBe(true);
    const whole = await zoom(page);

    await page.keyboard.press('Control+k');
    await page.getByRole('combobox', { name: 'Say what you want' }).fill('tidy up');
    await expect(page.getByRole('option').first()).toHaveText('Tidy up');
    await page.keyboard.press('Enter');
    await expect.poll(() => zoom(page), { timeout: 15_000 }).toBeGreaterThan(whole * 2);
    // They have arrived, and their cables hang between them again.
    await expect(page.locator('.node-canvas-content[data-flock]')).toHaveCount(0);
    await expect(page.locator('.connections-layer')).toHaveCSS('opacity', '1');
    expect(await inSight()).toBe(true);
    const tidy = new Map((await places()).map((one) => [one.id, one]));
    for (let i = 0; i < 60; i++) if (i % 3) expect(tidy.get(`n${i - 1}`)!.right).toBeLessThan(tidy.get(`n${i}`)!.left);

    await page.keyboard.press('Control+z');
    /** The cards that stand elsewhere than they did, seen from the first of them. */
    await expect.poll(async () => {
        const [all, by] = [new Map((await places()).map((one) => [one.id, one])), await zoom(page)];
        const first = all.get('n0')!;
        return Array.from({ length: 60 }, (_, i) => i).filter((i) => {
            const { left, top } = all.get(`n${i}`)!;
            return Math.hypot((left - first.left) / by - (i % 3) * 400, (top - first.top) / by - Math.floor(i / 3) * 400) > 20;
        });
    }, { timeout: 15_000 }).toEqual([]);
    await expect.poll(inSight).toBe(true);
});
