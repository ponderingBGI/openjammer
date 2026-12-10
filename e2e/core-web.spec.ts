import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';

/**
 * The engine in the page (`?core=web`, plan step A13): no engine on the
 * computer. The page fetches and checks `public/core-web/`, starts the engine
 * on its audio thread, and the canvas shows the shipped example through the
 * same adapter as for a served patch. A value change is heard, and undo
 * takes it back, in the engine and in the sound.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** How loud the engine's node plays now: the RMS of a few blocks, read off an analyser beside it. */
async function loudness(page: import('@playwright/test').Page): Promise<number> {
    return page.evaluate(async () => {
        const web = (window as unknown as { __ojWebCore: { context: AudioContext; node: AudioWorkletNode } }).__ojWebCore;
        const probe = web as unknown as { analyser?: AnalyserNode };
        if (!probe.analyser) {
            probe.analyser = web.context.createAnalyser();
            probe.analyser.fftSize = 2048;
            web.node.connect(probe.analyser);
        }
        const samples = new Float32Array(2048);
        let most = 0;
        for (let i = 0; i < 5; i++) {
            await new Promise((resolve) => setTimeout(resolve, 60));
            probe.analyser.getFloatTimeDomainData(samples);
            most = Math.max(most, Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length));
        }
        return most;
    });
}

test('the page plays the example on its own engine; a change is heard and undone', async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const sockets: string[] = [];
    page.on('websocket', (socket) => sockets.push(socket.url()));
    await page.goto('/?core=web');

    const node = (id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
    for (const id of ['lfo', 'sweep', 'osc', 'lp', 'out']) await expect(node(id)).toBeVisible({ timeout: 30_000 });

    // A browser starts a page's sound once a person touched the page.
    await page.locator('body').click({ position: { x: 700, y: 700 } });
    const chip = page.getByTestId('core-audio');
    await expect(chip).toContainText('This browser');
    await expect(chip).toHaveAttribute('data-state', 'ok');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await page.screenshot({ path: testInfo.outputPath('playing.png') });

    // The saw's level down to nothing: the engine takes it and the page goes quiet.
    const level = node('osc').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('Home');
    const levelNow = () =>
        page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('osc')?.sets.get('level'));
    await expect.poll(levelNow).toBe('0');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);

    // Ctrl+Z: the engine's own undo, and the sound is back.
    await page.locator('body').click({ position: { x: 700, y: 700 } });
    await page.keyboard.press('Control+z');
    await expect.poll(levelNow).toBe('0.4');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);

    // Nothing left the page: no socket was opened, and nothing went wrong.
    expect(sockets).toEqual([]);
    expect(errors).toEqual([]);
});
