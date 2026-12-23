import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * Asking on the canvas, on the engine in the page, with the service at
 * OpenRouter played by the test: Ctrl+K at a node, an ask before anybody
 * signed in, the key pasted in the same field, and the ask goes off by itself.
 * The canvas is the person's all the while, the new node is in sight, and one
 * Ctrl+Z takes it away.
 */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const field = (page: Page) => page.getByRole('combobox', { name: 'Say what you want' });
const turn = (...output: unknown[]) => ({
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' },
    body: `data: ${JSON.stringify({ type: 'response.completed', response: { output } })}\n\n`,
});

test('an ask waits for an account in its own field, works while the person goes on, and is one undo', async ({ page }) => {
    const asked: Array<{ input: Array<{ content?: string; output?: string }> }> = [];
    let answer!: () => void;
    const thinking = new Promise<void>((resolve) => (answer = resolve));
    await page.route('https://openrouter.ai/api/v1/responses', async (route) => {
        asked.push(route.request().postDataJSON() as (typeof asked)[number]);
        if (asked.length === 1) {
            await thinking;
            return route.fulfill(turn({ type: 'function_call', call_id: 'c1', name: 'edit', arguments: JSON.stringify({ lines: 'node echo audio.delay time=0.375' }) }));
        }
        return route.fulfill(turn({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'An echo, not wired yet.' }] }));
    });
    await page.goto('/?core=web');
    await expect(node(page, 'osc')).toBeVisible({ timeout: 30_000 });

    const osc = (await node(page, 'osc').boundingBox())!;
    await page.mouse.move(osc.x + osc.width / 2, osc.y + 12);
    await page.keyboard.press('Control+k');
    await field(page).fill('put an echo after this');
    await page.keyboard.press('Enter');
    // Nobody pays yet: the same field asks who does.
    const key = page.getByLabel('A key from Claude, OpenAI or OpenRouter');
    await expect(key).toBeVisible();
    expect(asked).toHaveLength(0);
    await key.fill('sk-or-v1-0123456789abcdef0123456789abcdef');
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]!.input[0]!.content).toContain('They point at: osc');

    // While it thinks the field is gone, and the canvas answers to the person: they start another ask.
    await expect(field(page)).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'put an echo after this' })).toBeVisible();
    await page.mouse.move(700, 600);
    await page.keyboard.press('Control+k');
    await expect(field(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(field(page)).toHaveCount(0);

    answer();
    await expect(node(page, 'echo')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'An echo, not wired yet.' })).toBeVisible();
    expect(asked[1]!.input.at(-1)!.output).toContain('Done.');

    // In sight, and on nothing.
    const cards = await page.locator('.oj-node').evaluateAll((all) =>
        all.map((card) => {
            const { left, top, right, bottom } = card.getBoundingClientRect();
            return { id: card.querySelector('[data-node-id]')?.getAttribute('data-node-id'), left, top, right, bottom };
        }),
    );
    const echo = cards.find(({ id }) => id === 'echo')!;
    const { width, height } = page.viewportSize()!;
    expect(echo.left).toBeGreaterThanOrEqual(0);
    expect(echo.top).toBeGreaterThanOrEqual(0);
    expect(echo.right).toBeLessThanOrEqual(width);
    expect(echo.bottom).toBeLessThanOrEqual(height);
    const covered = cards.filter((other) => other !== echo && echo.left < other.right && other.left < echo.right && echo.top < other.bottom && other.top < echo.bottom);
    expect(covered.map(({ id }) => id)).toEqual([]);

    await page.keyboard.press('Control+z');
    await expect(node(page, 'echo')).toHaveCount(0);
    await expect(node(page, 'osc')).toBeVisible();
});

test('a name is a command: it adds the node without asking anybody', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'osc')).toBeVisible({ timeout: 30_000 });
    const before = await page.locator('[data-canvas-node-root]').count();
    await page.mouse.move(700, 600);
    await page.keyboard.press('Control+k');
    await field(page).fill('reverb');
    await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(before + 1);
    await expect(field(page)).toHaveCount(0);
});

test('opened at a place, the empty field has a handful to add there, and a word narrows it', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'osc')).toBeVisible({ timeout: 30_000 });
    const before = await page.locator('[data-canvas-node-root]').count();
    // What the canvas's + and right-click call (`openAsk`).
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('openjammer:ask', { detail: { at: { x: 420, y: 620 } } })));
    await expect(page.getByRole('option')).toHaveCount(5);
    await expect(page.locator('[role="option"][aria-selected="true"]')).toHaveCount(0);
    await page.keyboard.type('gain');
    await expect(page.getByRole('option').first()).toHaveText('Gain');
    await field(page).fill('');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(before + 1);
    await expect(field(page)).toHaveCount(0);
});
