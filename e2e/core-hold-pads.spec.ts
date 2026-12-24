import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim } from './helpers/midi';
import { needsPageCore } from './journeys/coreSupport';

/** Effects that last as long as a button is held (`src/components/Nodes/HoldPad.tsx`): a beat repeat and a tape stop. */

needsPageCore();

type Core = { __ojCore: { session: { patch: { wires: Map<string, string>; nodes: Map<string, { sets: Map<string, string> }> } } } };
const wired = (page: Page, input: string) => page.evaluate((input) => (window as unknown as Core).__ojCore.session.patch.wires.get(input), input);
const holds = (page: Page, node: string, input: string) => page.evaluate(([node, input]) => (window as unknown as Core).__ojCore.session.patch.nodes.get(node!)?.sets.get(input!), [node, input]);

async function add(page: Page, words: string, card: string): Promise<void> {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await expect(page.getByRole('dialog', { name: 'Ask' }).getByRole('option').first()).toContainText(card);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: 'Ask' })).toHaveCount(0);
}

test('a beat repeat and a tape stop last as long as a hand or a pad holds them', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="out"]')).toBeVisible({ timeout: 30_000 });
    const send = (...bytes: number[]) => page.evaluate((message) => (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi.send(message), bytes);

    await add(page, 'stutter', 'Beat repeat');
    const repeat = page.getByRole('button', { name: 'repeat: Hold to repeat' });
    await expect(repeat).toHaveAttribute('aria-pressed', 'false');
    // It is in the way of the sound, and lets it through.
    await expect.poll(() => wired(page, 'repeat.audio')).toBeTruthy();

    // A hand holds it, and it is no step to undo.
    await repeat.hover();
    await page.mouse.down();
    await expect(repeat).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => holds(page, 'repeat', 'held')).toMatch(/^(1|on)$/);
    await page.screenshot({ path: test.info().outputPath('held.png') });
    await page.mouse.up();
    await expect(repeat).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => holds(page, 'repeat', 'held')).toBeUndefined();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(repeat).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(repeat).toHaveAttribute('aria-pressed', 'false');

    await add(page, 'tape stop', 'Tape stop');
    const brake = page.getByRole('button', { name: 'brake: Hold to stop the tape' });
    await expect(brake).toBeVisible();

    // The first touch brings the MiniLab. Hit under each button, a pad has it from then on.
    await send(0xb0, 74, 60);
    await expect(page.getByRole('group', { name: 'Arturia MiniLab 3' })).toBeVisible();
    for (const [button, key, input] of [[repeat, 38, 'repeat.held'], [brake, 39, 'brake.held']] as const) {
        await button.hover();
        await page.mouse.down();
        await page.waitForTimeout(150);
        await send(0x99, key, 90);
        await send(0x89, key, 0);
        await page.mouse.up();
        await expect.poll(() => wired(page, input)).toMatch(/^keys\.p\d+$/);
        await expect(button).toHaveAttribute('aria-pressed', 'false');
        // Down it lasts, however softly, and up it is over.
        await send(0x99, key, 9);
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        await page.waitForTimeout(300);
        await expect(button).toHaveAttribute('aria-pressed', 'true');
        await send(0x89, key, 0);
        await expect(button).toHaveAttribute('aria-pressed', 'false');
    }
    await page.screenshot({ path: test.info().outputPath('on-pads.png') });

    // A shorter piece is one press away.
    await page.getByRole('button', { name: 'A quarter' }).or(page.getByRole('radio', { name: 'A quarter' })).or(page.getByRole('tab', { name: 'A quarter' })).first().click();
    await expect.poll(() => holds(page, 'repeat', 'length')).toBe('4');
});
