import { expect, test } from './helpers/coreTest';
import { installWebMidiShim } from './helpers/midi';
import { loudness, needsPageCore } from './journeys/coreSupport';

/** Whatever makes a sound on the canvas is silenced and heard again on its own card (`src/components/Nodes/EffectSwitch.tsx`), while it plays on. */

needsPageCore();

test('what makes a sound is muted by its button, a key, its name and a pad', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="out"]')).toBeVisible({ timeout: 30_000 });
    const send = (...bytes: number[]) => page.evaluate((message) => (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi.send(message), bytes);
    const byName = async (words: string, title: string) => {
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type(words);
        await expect(page.getByRole('dialog', { name: 'Ask' }).getByRole('option').first()).toContainText(title);
        await page.keyboard.press('Enter');
        await expect(page.getByRole('dialog', { name: 'Ask' })).toHaveCount(0);
    };

    // A key that is held all along.
    await send(0xb0, 74, 60);
    await expect(page.getByRole('group', { name: 'Arturia MiniLab 3' })).toBeVisible();
    await send(0x90, 60, 110);
    const heard = () => expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    const silent = () => expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.0005);
    await heard();

    const card = page.locator('[data-canvas-node-root="synth"]');
    const mute = card.getByRole('button', { name: 'Synth on' });
    // A hand that goes straight for the head of the card takes the card: what it has not seen yet it does not press.
    await page.mouse.move(5, 5);
    const at = (await mute.boundingBox())!;
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await expect(card.locator('.oj-node')).toHaveClass(/is-selected/);
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await card.hover();
    await mute.click();
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await silent();
    await page.mouse.move(5, 5);
    await page.screenshot({ path: test.info().outputPath('muted.png') });
    await page.keyboard.press('ControlOrMeta+z');
    await heard();

    await byName('mute synth', 'Mute Synth');
    await silent();
    await byName('bring back the synth', 'Unmute Synth');
    await heard();

    // Alone, and all of it again.
    await byName('drums', 'Drums');
    const drums = page.locator('[data-canvas-node-root="drums"]').getByRole('button', { name: 'Drums on' });
    await expect(drums).toHaveAttribute('aria-pressed', 'true');
    await byName('solo drums', 'Solo Drums');
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await silent();
    await byName('solo off', 'Unmute all');
    await heard();
    await expect(drums).toHaveAttribute('aria-pressed', 'true');

    // Hit under the button, a pad switches it from then on.
    await card.hover();
    await mute.hover();
    await page.mouse.down();
    await page.waitForTimeout(150);
    await send(0x99, 38, 90);
    await send(0x89, 38, 0);
    await page.mouse.up();
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    for (const as of [silent, heard]) {
        await send(0x99, 38, 90);
        await send(0x89, 38, 0);
        await as();
    }
    await send(0x80, 60, 0);
});
