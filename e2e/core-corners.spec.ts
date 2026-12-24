import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { needsPageCore, openCoreStarter } from './journeys/coreSupport';

/**
 * The song up to the top bar: what floats over it covers no track and no
 * control. The Ask button is in the bar, what comes out of it opens within the
 * window, and a short message stands at the song's foot.
 */
needsPageCore();

type Bridged = Window & { __openjammerE2E: { door(): Promise<typeof import('../src/ai/door')> } };
type Box = { x: number; y: number; width: number; height: number };

const apart = (a: Box, b: Box) => a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y;
const boxOf = async (page: Page, selector: string): Promise<Box> => (await page.locator(selector).first().boundingBox())!;

for (const [width, height] of [[1440, 900], [1024, 700], [480, 800]] as const) {
    test(`over a song that fills ${width} by ${height}, nothing covers a track or a control`, async ({ page }) => {
        await openCoreStarter(page, 'Paper Sketch');
        await page.setViewportSize({ width, height });
        await expect(page.locator('.arrangement-clip')).not.toHaveCount(0);
        const pebble = page.getByRole('button', { name: 'Ask', exact: true });

        await test.step('the Ask button is in the top bar, beside the name and the transport, and on no track', async () => {
            await expect.poll(async () => (await pebble.boundingBox())!.y).toBeGreaterThanOrEqual(0);
            const at = (await pebble.boundingBox())!;
            // A narrow window has no room in the bar: it is in the empty corner under it.
            if (width > 620) expect(at.y + at.height).toBeLessThanOrEqual(47);
            for (const other of ['.oj-topbar__brand', '.oj-transport', '.oj-topbar__cluster--right', '.arrangement-track']) expect(apart(at, await boxOf(page, other)), other).toBe(true);
            await pebble.hover();
            expect((await pebble.boundingBox())!.width).toBeLessThan(50);
        });

        await test.step('it opens within the window, under the bar', async () => {
            await pebble.click();
            const field = page.getByRole('dialog', { name: 'Ask' });
            await expect(field.getByRole('combobox')).toBeFocused();
            await expect.poll(async () => (await field.boundingBox())!.y).toBeGreaterThan(46);
            await page.keyboard.press('Escape');
            await expect(field).toHaveCount(0);
        });

        await test.step('an agent that asks to come in can be answered', async () => {
            await page.evaluate(async () => {
                const { useDoor } = await (window as unknown as Bridged).__openjammerE2E.door();
                useDoor.setState({ asking: { name: 'Claude', port: 1 } as never });
            });
            const yes = page.getByRole('button', { name: 'Yes', exact: true });
            await expect(yes).toBeVisible();
            await expect.poll(async () => (await yes.boundingBox())!.y).toBeGreaterThan(46);
            await yes.click({ trial: true });
            await page.evaluate(async () => (await (window as unknown as Bridged).__openjammerE2E.door()).useDoor.setState({ asking: null as never }));
        });

        await test.step('a message covers no track', async () => {
            await page.keyboard.press('Control+Shift+E');
            const message = page.locator('[data-sonner-toast]').first();
            await expect(message).toBeVisible();
            await expect(message).toHaveAttribute('data-mounted', 'true');
            await expect.poll(async () => { const { y, height: tall } = (await message.boundingBox())!; return y + tall; }).toBeLessThanOrEqual(height);
            const said = (await message.boundingBox())!;
            for (const track of await page.locator('.arrangement-track').all()) expect(apart(said, (await track.boundingBox())!)).toBe(true);
        });
    });
}
