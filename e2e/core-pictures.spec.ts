import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { keyboardOn } from './helpers/keyboardOn';

/** Pictures on the engine in the page: a Screen shows what is wired into it, and moves with it. */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

const edit = (page: Page, lines: string[]) =>
    page.evaluate((lines) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('edit', { lines }), lines.join('\n'));

/** The colour in the middle of what a Screen shows. */
const middle = (page: Page, screen: string) =>
    page.locator(`[data-picture-out="${screen}"] canvas`).evaluate((canvas: HTMLCanvasElement) => [...canvas.getContext('2d')!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data]);

/** The page with its engine up and playing: it runs once a person touches the page. */
async function open(page: Page) {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
}

/** How many different colours one pixel of a Screen has in two seconds. */
const coloursIn2s = (page: Page, screen: string) =>
    page.locator(`[data-picture-out="${screen}"] canvas`).evaluate(async (canvas: HTMLCanvasElement) => {
        const colours = new Set<string>();
        const until = performance.now() + 2000;
        while (performance.now() < until) {
            colours.add(canvas.getContext('2d')!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data.join());
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return colours.size;
    });

test('a Screen shows a colour, a blend of two pictures, and follows one that moves', async ({ page }) => {
    await open(page);
    // Out of sight it is not drawn: it stands where the keys were.
    const made = await page.evaluate((lines) => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } }).__ojCore.session.edit(lines), [
        'node red picture.fill colour=1,0,0 width=64 height=64',
        'node blue picture.fill colour=0,0,1 width=64 height=64',
        'node both picture.blend mix=0',
        'node screen picture.out',
        'wire red.picture -> both.a',
        'wire blue.picture -> both.b',
        'wire both.picture -> screen.picture',
        'layout node keys place x=-900 y=0',
        'layout node screen place x=0 y=0',
    ]);
    expect(made.ok).toBe(true);
    await expect(page.locator('[data-picture-out="screen"] canvas')).toBeVisible();
    await expect.poll(() => middle(page, 'screen')).toEqual([255, 0, 0, 255]);

    // Nothing is edited from here on: the picture moves by itself.
    // The wave swings around where the mix stands, so it stands where there is room on both sides.
    const moving = await edit(page, ['node lfo ctl.lfo rate=1', 'set both.mix 0.5', 'wire lfo.value -> both.mix']);
    expect(moving.ok, moving.text).toBe(true);
    expect(await coloursIn2s(page, 'screen')).toBeGreaterThan(12);
});

test('a large picture that moves takes nothing from the sound', async ({ page }) => {
    await open(page);
    const made = await edit(page, [
        'node one picture.plasma width=1024 height=1024',
        'node two picture.fill colour=0,0,1 width=1024 height=1024',
        'node both picture.blend',
        'node screen picture.out',
        'node lfo ctl.lfo rate=1',
        'wire one.picture -> both.a',
        'wire two.picture -> both.b',
        'wire lfo.value -> both.mix',
        'wire both.picture -> screen.picture',
    ]);
    expect(made.ok, made.text).toBe(true);
    await expect(page.locator('[data-picture-out="screen"] canvas')).toBeVisible();
    // The page's sound goes on in step with the clock on the wall: a block that comes late holds it up.
    const context = () => page.evaluate(() => {
        const { context } = (window as unknown as { __ojWebCore: { context: AudioContext } }).__ojWebCore;
        const played = (window as unknown as { __ojCore: { session: { audio(): Promise<{ played?: number; rate?: number } | null> } } }).__ojCore.session.audio();
        return played.then((audio) => ({ at: performance.now() / 1000, played: (audio?.played ?? 0) / context.sampleRate }));
    });
    const before = await context();
    expect(await coloursIn2s(page, 'screen')).toBeGreaterThan(4);
    const after = await context();
    expect((after.played - before.played) / (after.at - before.at)).toBeGreaterThan(0.95);
});

test('a photo dropped on the canvas is there, and goes behind a picture on a Screen', async ({ page }) => {
    await open(page);
    // A photo as a phone keeps one: a JPEG, its left quarter red, the rest green.
    await page.evaluate(async () => {
        const canvas = Object.assign(document.createElement('canvas'), { width: 3000, height: 2000 });
        const brush = canvas.getContext('2d')!;
        for (const [at, colour] of ['#f00', '#0f0'].entries()) {
            brush.fillStyle = colour;
            brush.fillRect(at * 750, 0, 3000, 2000);
        }
        const photo = await new Promise<Blob>((done) => canvas.toBlob((blob) => done(blob!), 'image/jpeg', 0.95));
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([photo], 'beach.jpg', { type: 'image/jpeg' }));
        const target = document.querySelector('.node-canvas')!;
        for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: 420, clientY: 200 }));
    });
    const card = page.locator('[data-photo-card]');
    await expect(card).toHaveAttribute('data-photo-state', 'done');
    const photo = await card.getAttribute('data-photo-card');
    const made = await edit(page, ['node blue picture.fill colour=0,0,1 width=64 height=64', 'node both picture.blend mix=0', 'node screen picture.out', `wire ${photo}.picture -> both.a`, 'wire blue.picture -> both.b', 'wire both.picture -> screen.picture']);
    expect(made.ok, made.text).toBe(true);
    await expect(page.locator('[data-picture-out="screen"] canvas')).toBeVisible();
    // Green, as well as a JPEG keeps it.
    await expect.poll(async () => (await middle(page, 'screen')).map((byte) => Math.round(byte / 16))).toEqual([0, 16, 0, 16]);
});

test('a sound put into the size of a circle makes it pulse, and notes put into its colour give each chord one', async ({ page }) => {
    await open(page);
    const made = await edit(page, ['node dot picture.shape size=0.2 width=160 height=90', 'node screen picture.out', 'wire dot.picture -> screen.picture']);
    // The assistant is told of a Screen that stays empty: this one is none, though its picture is still being made.
    expect(made).toMatchObject({ ok: true, text: 'Done.' });
    const cards = page.locator('[data-canvas-node-root]');
    const before = await cards.count();
    /** How much of the Screen the shape fills. */
    const filled = () => page.locator('[data-picture-out="screen"] canvas').evaluate((canvas: HTMLCanvasElement) => {
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
        let there = 0;
        for (let i = 0; i < data.length; i += 4) if (Math.max(data[i]!, data[i + 1]!, data[i + 2]!) > 60) there++;
        return there / (data.length / 4);
    });
    await expect.poll(filled).toBeGreaterThan(0.01);
    const still = await filled();

    // The cable by hand: from the synth's sound into the circle's size.
    await openCard(page, 'dot');
    // Whole in the window, though a card was opened while the view made room for it: out of sight it would not be drawn.
    await expect(page.locator('[data-picture-out="screen"]')).toBeInViewport({ ratio: 0.99 });
    const at = async (node: string, port: string) => {
        const box = (await page.locator(`[data-node-id="${node}"][data-port-id="${port}"]`).boundingBox())!;
        return [box.x + box.width / 2, box.y + box.height / 2] as const;
    };
    await page.mouse.move(...(await at('synth', 'audio')));
    await page.mouse.down();
    await page.mouse.move(...(await at('dot', 'size')), { steps: 12 });
    await page.mouse.up();
    const wires = () => page.evaluate(() => [...(window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch.wires].map(([to, from]) => `${from} -> ${to}`));
    await expect.poll(wires).toEqual(expect.arrayContaining(['synth-level.level -> synth-sway.by', 'synth-sway.move -> dot.size']));
    // What turns the sound into a number is on the cable, and no card.
    expect(await cards.count()).toBe(before);

    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(filled, { intervals: [50] }).toBeGreaterThan(still * 1.5);
    await page.keyboard.up('KeyZ');
    await expect.poll(filled, { timeout: 10_000 }).toBeLessThan(still * 1.1);

    const tinted = await edit(page, ['wire keys.notes -> dot.colour']);
    expect(tinted.ok, tinted.text).toBe(true);
    const first = await middle(page, 'screen');
    await page.keyboard.press('KeyZ');
    await expect.poll(() => middle(page, 'screen')).not.toEqual(first);
    await page.waitForTimeout(500);
    const one = await middle(page, 'screen');
    await page.keyboard.press('KeyB');
    await expect.poll(async () => (await middle(page, 'screen')).reduce((far, byte, at) => far + Math.abs(byte - one[at]!), 0)).toBeGreaterThan(80);
    expect(await cards.count()).toBe(before);
});

test('notes wired into a switch of pictures choose one with the white keys', async ({ page }) => {
    await open(page);
    const made = await edit(page, [
        'node red picture.fill colour=1,0,0 width=64 height=64', 'node green picture.fill colour=0,1,0 width=64 height=64', 'node blue picture.fill colour=0,0,1 width=64 height=64',
        'node change picture.pick', 'node screen picture.out',
        'wire red.picture -> change.a', 'wire green.picture -> change.b', 'wire blue.picture -> change.c', 'wire change.picture -> screen.picture',
        'wire keys.notes -> change.pick',
    ]);
    expect(made).toMatchObject({ ok: true, text: 'Done.' });
    // The keys' cable goes straight into the switch: the five nodes put are the only new cards.
    await expect(page.locator('[data-canvas-node-root="number"], [data-canvas-node-root="keys-value"]')).toHaveCount(0);
    await expect.poll(() => middle(page, 'screen')).toEqual([255, 0, 0, 255]);
    await keyboardOn(page);
    await page.keyboard.press('KeyC');
    await expect.poll(() => middle(page, 'screen')).toEqual([0, 0, 255, 255]);
    await page.keyboard.press('KeyX');
    await expect.poll(() => middle(page, 'screen')).toEqual([0, 255, 0, 255]);
    await page.keyboard.press('KeyZ');
    await expect.poll(() => middle(page, 'screen')).toEqual([255, 0, 0, 255]);
});
