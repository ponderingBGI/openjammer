import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { keyboardOn } from './helpers/keyboardOn';

/**
 * Every control on a card is what it is (`choices=` and `step=` in a kind's
 * `kind.oj`): a switch for the pedal, that leaves the keys to the player; a
 * dial that counts; a number with no ends. One gesture is one undo.
 */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

type Core = {
    __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> }; request(line: string): Promise<unknown> } };
    __ojWebCore: { context: AudioContext; node: AudioNode };
    __loud: () => number;
};
const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const holds = (page: Page, node: string, port: string) => page.evaluate(([node, port]) => (window as unknown as Core).__ojCore.session.patch.nodes.get(node)?.sets.get(port), [node, port] as const);
const say = (page: Page, ...lines: string[]) => page.evaluate(async (lines) => {
    for (const line of lines) await (window as unknown as Core).__ojCore.session.request(line);
}, lines);

async function start(page: Page): Promise<void> {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/?core=web');
    await expect(page.locator('[data-core-key]').first()).toBeVisible({ timeout: 30_000 });
}

test('the pedal is a switch: flipped, a key let go rings on, and undo lets it go', async ({ page }) => {
    await start(page);
    await keyboardOn(page);
    await say(page, 'kind synth audio.poly');
    await page.evaluate(() => {
        const w = window as unknown as Core;
        const heard = w.__ojWebCore.context.createAnalyser();
        heard.fftSize = 4096;
        w.__ojWebCore.node.connect(heard);
        const frames = new Float32Array(4096);
        w.__loud = () => {
            heard.getFloatTimeDomainData(frames);
            return Math.sqrt(frames.reduce((sum, x) => sum + x * x, 0) / frames.length);
        };
    });
    const loud = () => page.evaluate(() => (window as unknown as Core).__loud());
    await openCard(page, 'synth');
    await card(page, 'synth').getByText('Sustain', { exact: true }).click();
    await expect.poll(() => holds(page, 'synth', 'sustain')).toBe('1');
    // The switch has the focus, and the keys play all the same.
    await page.keyboard.down('b');
    await expect.poll(loud).toBeGreaterThan(0.01);
    await page.keyboard.up('b');
    await page.waitForTimeout(1200);
    expect(await loud()).toBeGreaterThan(0.01);
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'synth', 'sustain')).toBeUndefined();
    await expect.poll(loud).toBeLessThan(0.001);
});

test('a dial that counts goes by ones, choices are pictures, and each gesture is one undo', async ({ page }) => {
    await start(page);
    await say(page, 'layout node arp place x=200 y=-240', 'node arp note.arp');
    const octaves = card(page, 'arp').getByRole('slider', { name: 'Octaves' });
    await expect(octaves).toBeVisible();
    const box = (await octaves.boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 20);
    await page.mouse.down();
    const seen = new Set<string | undefined>();
    for (let i = 1; i <= 10; i++) {
        await page.mouse.move(box.x + 20, box.y + 20 - 9 * i);
        await page.waitForTimeout(40);
        seen.add(await holds(page, 'arp', 'octaves'));
    }
    await page.mouse.up();
    await expect.poll(() => holds(page, 'arp', 'octaves')).toBe('3');
    for (const value of seen) expect(['1', '2', '3', undefined]).toContain(value);
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'arp', 'octaves')).toBeUndefined();

    await card(page, 'arp').getByRole('tab', { name: 'As played' }).click();
    await expect.poll(() => holds(page, 'arp', 'order')).toBe('3');
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => holds(page, 'arp', 'order')).toBe('2');
});

test('a number with no ends is pulled or typed', async ({ page }) => {
    await start(page);
    await say(page, 'layout node wave place x=200 y=-280', 'node wave ctl.cycle');
    const high = card(page, 'wave').getByRole('button', { name: /^High/ });
    const box = (await high.boundingBox())!;
    await page.mouse.move(box.x + 8, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + 68, box.y + 8, { steps: 6 });
    await page.mouse.up();
    await expect.poll(async () => Number(await holds(page, 'wave', 'high'))).toBeGreaterThan(1.2);
    await page.keyboard.press('Control+z');
    await expect.poll(() => holds(page, 'wave', 'high')).toBeUndefined();
    await high.click();
    await page.keyboard.type('2800');
    await page.keyboard.press('Enter');
    await expect.poll(() => holds(page, 'wave', 'high')).toBe('2800');
});
