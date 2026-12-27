import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';

/**
 * An open card says each input once: a dial has its socket under it
 * (`Jack`, `src/core/faceInputs.ts`), and a dial that a cable turns moves by
 * itself. On the page's own engine and the patch the app starts with.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const socket = (page: Page, node: string, port: string) => page.locator(`[data-node-id="${node}"][data-port-id="${port}"]`);
type Core = { __ojCore: { session: { patch: { wires: Map<string, string> }; request(line: string): Promise<unknown> } } };
const wire = (page: Page, input: string) => page.evaluate((input) => (window as unknown as Core).__ojCore.session.patch.wires.get(input), input);

for (const [width, height] of [[1440, 900], [1280, 720]] as const) {
    test(`the open synth is whole, clear of the transport, with every input there once at ${width} by ${height}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.goto('/?core=web');
        await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
        await openCard(page, 'synth');
        const box = (await card(page, 'synth').boundingBox())!;
        const pill = (await page.locator('.oj-transport').first().boundingBox())!;
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(pill.y);
        for (const port of ['notes', 'pedal', 'bend', 'touch', 'tone', 'attack', 'release', 'room', 'level']) {
            await expect(socket(page, 'synth', port)).toHaveCount(1);
            await expect(socket(page, 'synth', port)).toBeVisible();
        }
        await expect(card(page, 'synth').getByRole('slider', { name: /^(touch|tone|attack|release|room|level)$/i })).toHaveCount(6);
    });
}

test('a cable let go on a dial turns it, and pulled from there only that one comes', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await openCard(page, 'keys');

    // Over the synth the card opens, and its dials show their sockets.
    await socket(page, 'keys', 'wheel').hover();
    await page.mouse.down();
    const box = (await card(page, 'synth').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 20, { steps: 8 });
    await expect(socket(page, 'synth', 'release')).toBeVisible();
    await socket(page, 'synth', 'release').hover();
    await page.mouse.up();
    await expect.poll(() => wire(page, 'synth.release')).toBe('keys.wheel');

    // The dial is the cable's now: it stands where the wheel stands, and no key turns it.
    // The card folds up again now that no cable is held over it, and what is folded away is not drawn: open it and it stands there at once.
    await openCard(page, 'synth');
    const release = card(page, 'synth').getByRole('slider', { name: 'release' });
    await expect(release).toHaveAttribute('aria-readonly', 'true');
    await expect(release).toHaveAttribute('aria-valuenow', '0');
    // The rope into the synth goes in at its notes, as before.
    await expect(socket(page, 'synth', 'release')).toHaveAttribute('data-goes-in', 'notes');
    expect(await wire(page, 'synth.notes')).toBe('keys.notes');
});

test('an opened card pushes the ones beside it out of its way, and they come back', async ({ page }) => {
    // Room for all of them above the timeline.
    await page.setViewportSize({ width: 1440, height: 1400 });
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<unknown> } } }).__ojCore.session.edit([
        'node room audio.reverb', 'node echo audio.delay',
        'layout node room place x=300 y=250', 'layout node echo place x=320 y=470',
    ]));
    const box = async (id: string) => (await card(page, id).locator('.oj-node').first().boundingBox())!;
    // In the canvas's own pixels: it steps back for a card that is taller than the room there is.
    const under = (over: string, below: string) => page.evaluate(([over, below]) => {
        const [a, b] = [over, below].map((id) => document.querySelector<HTMLElement>(`[data-canvas-node-root="${id}"] .oj-node`)!);
        return (b!.getBoundingClientRect().top - a!.getBoundingClientRect().bottom) * a!.offsetWidth / a!.getBoundingClientRect().width;
    }, [over, below] as const);
    const placeOf = (id: string) => page.evaluate((id) => (window as unknown as { __ojCore: { session: { patch: { layout: { get(id: string): unknown } } } } }).__ojCore.session.patch.layout?.get?.(id), id);
    await expect(card(page, 'echo')).toBeVisible();
    const [atRest, behind] = [await under('synth', 'room'), await under('room', 'echo')];
    const place = await placeOf('room');
    const { height } = await box('room');

    await openCard(page, 'synth');
    await expect.poll(() => under('synth', 'room')).toBeCloseTo(atRest, 0);
    await expect.poll(() => under('room', 'echo')).toBeCloseTo(behind, 0);
    expect(await placeOf('room')).toEqual(place);

    // Pressed, it stays under the pointer, though the other card closes; carried, it is where the hand is.
    const held = await box('room');
    await page.mouse.move(held.x + 60, held.y + 16);
    await page.mouse.down();
    await expect(card(page, 'synth').locator('.oj-node').first()).not.toHaveClass(/is-open/);
    await page.waitForTimeout(400);
    expect((await box('room')).y).toBeCloseTo(held.y, 0);
    await page.mouse.move(held.x + 100, held.y + 6, { steps: 5 });
    await expect.poll(async () => (await box('room')).x).toBeCloseTo(held.x + 40, 0);
    expect((await box('room')).y).toBeCloseTo(held.y - 10, 0);
    // The one behind it is not in the hand, and goes home.
    await page.mouse.up();
    await expect.poll(() => under('synth', 'echo')).toBeCloseTo(atRest + behind + height, 0);

    // Carrying it was one step.
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => under('synth', 'room')).toBeCloseTo(atRest, 0);
});

test('what is focused beyond the edge of the canvas does not shift it under the hand', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const canvas = page.locator('.node-canvas');
    const box = (await canvas.boundingBox())!;
    // The paper is moved until the speaker lies half over the right edge.
    const out = (await card(page, 'out').locator('.oj-node').first().boundingBox())!;
    await page.mouse.move(box.x + 60, box.y + box.height / 3);
    await page.mouse.wheel(-(box.x + box.width - out.x - out.width / 2), 0);
    await expect.poll(async () => (await card(page, 'out').locator('.oj-node').first().boundingBox())!.x).toBeGreaterThan(out.x + 60);
    await page.waitForTimeout(300);
    const now = (await card(page, 'out').locator('.oj-node').first().boundingBox())!;
    expect(now.x + now.width).toBeGreaterThan(box.x + box.width + 20);
    await card(page, 'out').getByRole('button').last().focus();
    await card(page, 'out').getByRole('button').last().evaluate((button) => button.scrollIntoView());
    expect(await canvas.evaluate((element) => [element.scrollLeft, element.scrollTop])).toEqual([0, 0]);
});

test('a card laid on the edge of another slides off it, and one that lies there in the patch is shown beside it', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    // In the canvas's own pixels, between the right side of one and the left side of the other.
    const between = (one: string, other: string) => page.evaluate(([one, other]) => {
        const [a, b] = [one, other].map((id) => {
            const root = document.querySelector<HTMLElement>(`[data-canvas-node-root="${id}"]`)!;
            return root.style.display === 'contents' ? root.firstElementChild as HTMLElement : root;
        });
        return (b!.getBoundingClientRect().left - a!.getBoundingClientRect().right) * a!.offsetWidth / a!.getBoundingClientRect().width;
    }, [one, other] as const);
    const apart = await between('keys', 'synth');

    const title = (await card(page, 'synth').getByText('Synth').first().boundingBox())!;
    await page.mouse.move(title.x + 8, title.y + 8);
    await page.mouse.down();
    await page.mouse.move(title.x + 8 - 140, title.y + 8, { steps: 6 });
    await expect.poll(() => between('keys', 'synth')).toBeLessThan(0);
    await page.mouse.up();
    await expect.poll(() => between('keys', 'synth')).toBeCloseTo(40, 0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => between('keys', 'synth')).toBeCloseTo(apart, 0);

    // Whoever writes the patch may not know how wide a card is.
    const { x, y } = await page.evaluate(() => {
        const [, x, y] = document.querySelector<HTMLElement>('[data-canvas-node-root="synth"]')!.style.transform.match(/(-?[\d.]+)px, (-?[\d.]+)px/)!.map(Number);
        return { x: x!, y: y! };
    });
    await page.evaluate(([x, y]) => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<unknown> } } }).__ojCore.session.edit([
        'node room audio.reverb', `layout node room place x=${x} y=${y}`,
    ]), [x + 200, y] as const);
    await expect(card(page, 'room')).toBeVisible();
    await expect.poll(() => between('synth', 'room')).toBeCloseTo(40, 0);
    await expect.poll(() => between('room', 'out')).toBeGreaterThan(0);
});

test('a card with nothing inside spreads out over the canvas, its dials beside its picture, and folds up again', async ({ page }) => {
    await page.goto('/?core=web');
    const synth = card(page, 'synth');
    await expect(synth).toBeVisible({ timeout: 30_000 });
    const box = async () => { const { x, y, width, height } = (await synth.boundingBox())!; return [x, y, width, height].map(Math.round); };
    const twice = async () => { const head = (await synth.locator('.oj-node__header').boundingBox())!; await page.mouse.dblclick(head.x + head.width * 0.8, head.y + head.height / 2); };
    const before = await box();
    const dial = synth.getByRole('slider', { name: 'tone' });
    await expect(dial).toBeHidden();

    for (const [goIn, goOut] of [
        [twice, () => page.keyboard.press('q')],
        [() => page.keyboard.press('e'), twice],
    ] as const) {
        await goIn();
        // Wider than high, and all of it over the timeline.
        await expect.poll(async () => (await box())[2]!).toBeGreaterThan(before[2]! * 1.7);
        await expect.poll(async () => { const [, , width, height] = await box(); return width! / height!; }).toBeGreaterThan(1.5);
        const dock = (await page.locator('.arrangement-surface').boundingBox())!;
        await expect.poll(async () => { const [, top, , height] = await box(); return top! + height!; }).toBeLessThan(dock.y);
        expect((await box())[1]).toBeGreaterThan(0);
        const picture = (await synth.locator('.sound-picture').boundingBox())!;
        expect((await dial.boundingBox())!.x).toBeGreaterThan(picture.x + picture.width);
        // Still the same level: the ones it is joined to are there.
        await expect(card(page, 'keys')).toHaveCount(1);

        await goOut();
        await expect.poll(box).toEqual(before);
        await expect(dial).toBeHidden();
    }
});

test('a synthesizer has the first six of its dials on its card, and the tops of the next lead to all of them, in groups', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await page.evaluate(() => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<unknown> } } }).__ojCore.session.edit(['node moog audio.synth', 'layout node moog place x=1200 y=0']));
    const moog = card(page, 'moog');
    await page.keyboard.press('Alt+0');
    await expect(page.locator('.node-canvas-content[data-flying]')).toHaveCount(0);
    await moog.locator('.oj-node__header').click();
    const dials = moog.locator('.oj-knob[role=slider]');
    await expect(dials).toHaveCount(6);
    await moog.getByRole('button', { name: 'moog: all dials' }).click();
    await expect(moog.getByRole('region')).toHaveCount(4);
    await expect(dials).toHaveCount(32);
    // All of it is on the card, and the card is on the canvas, over the timeline.
    const astray = () => moog.evaluate((root) => {
        const within = (a: DOMRect, b: DOMRect) => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
        const paper = new DOMRect(0, 0, innerWidth, document.querySelector('.arrangement-surface')!.getBoundingClientRect().top);
        const shell = root.querySelector('.oj-node')!.getBoundingClientRect();
        return [!within(shell, paper) && 'the card', ...[...root.querySelectorAll('.oj-knob-wrap')].map((dial) => !within(dial.getBoundingClientRect(), shell) && dial.textContent)].filter(Boolean);
    });
    await expect.poll(astray).toEqual([]);
    await page.keyboard.press('q');
    await expect(moog.getByRole('region')).toHaveCount(0);
});

test('seen from far away a card says its name louder, and nothing on it moves', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(card(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const name = card(page, 'synth').locator('.name-field');
    const near = (await name.boundingBox())!.height;
    const sizes = () => page.locator('.oj-node').evaluateAll((all) => all.map((one) => [(one as HTMLElement).offsetWidth, (one as HTMLElement).offsetHeight]));
    const before = await sizes();
    const zoom = () => page.locator('.node-canvas-content').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
    const box = (await card(page, 'synth').locator('.oj-node__header').boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height + 60);
    await page.keyboard.down('Control');
    for (let turn = 0; turn < 40 && (await zoom()) > 0.45; turn++) await page.mouse.wheel(0, 60);
    await page.keyboard.up('Control');
    expect(await zoom()).toBeLessThan(0.45);
    // Less than half the size, and the name lost less than a third.
    await expect.poll(async () => (await name.boundingBox())!.height).toBeGreaterThan(near * 0.68);
    expect(await sizes()).toEqual(before);
    // It stays in the head of its card.
    const [head, said] = [(await card(page, 'synth').locator('.oj-node__header').boundingBox())!, (await name.boundingBox())!];
    expect(said.x).toBeGreaterThanOrEqual(head.x);
    expect(said.x + said.width).toBeLessThanOrEqual(head.x + head.width);
    expect(Math.abs(said.y + said.height / 2 - head.y - head.height / 2)).toBeLessThan(1.5);
});
