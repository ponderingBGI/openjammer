import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/** Pictures on the engine in the page: a Screen shows what is wired into it, and moves with it. */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

const edit = (page: Page, lines: string[]) =>
    page.evaluate((lines) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('edit', { lines }), lines.join('\n'));

/** The colour in the middle of what a Screen shows. */
const middle = (page: Page, screen: string) =>
    page.locator(`[data-picture-out="${screen}"] canvas`).evaluate((canvas: HTMLCanvasElement) => [...canvas.getContext('2d')!.getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data]);

test('a Screen shows a colour, a blend of two pictures, and follows one that moves', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // The engine runs once a person touches the page.
    await page.mouse.click(1000, 120);
    const made = await edit(page, [
        'node red picture.fill colour=1,0,0 width=64 height=64',
        'node blue picture.fill colour=0,0,1 width=64 height=64',
        'node both picture.blend mix=0',
        'node screen picture.out',
        'wire red.picture -> both.a',
        'wire blue.picture -> both.b',
        'wire both.picture -> screen.picture',
    ]);
    expect(made.ok, made.text).toBe(true);
    await expect(page.locator('[data-picture-out="screen"] canvas')).toBeVisible();
    await expect.poll(() => middle(page, 'screen')).toEqual([255, 0, 0, 255]);

    // Nothing is edited from here on: the picture moves by itself.
    const moving = await edit(page, ['node lfo ctl.lfo rate=1', 'wire lfo.value -> both.mix']);
    expect(moving.ok, moving.text).toBe(true);
    const seen = await page.locator('[data-picture-out="screen"] canvas').evaluate(async (canvas: HTMLCanvasElement) => {
        const colours = new Set<string>();
        const until = performance.now() + 2000;
        while (performance.now() < until) {
            colours.add(canvas.getContext('2d')!.getImageData(32, 32, 1, 1).data.join());
            await new Promise((resolve) => requestAnimationFrame(resolve));
        }
        return colours.size;
    });
    // Two a second, as a still picture is asked for, would be four.
    expect(seen).toBeGreaterThan(12);
});
