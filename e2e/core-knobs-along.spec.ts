import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim, VirtualMidiInput } from './helpers/midi';
import { needsPageCore } from './journeys/coreSupport';

/** The knobs and faders of a controller go where its keys go (`dialsAlong`). */

needsPageCore();

type Core = { __ojCore: { session: { patch: { wires: Map<string, string>; nodes: Map<string, { sets: Map<string, string> }> } } } };
const wire = (page: Page, to: string) => page.evaluate((to) => (window as unknown as Core).__ojCore.session.patch.wires.get(to), to);
const set = (page: Page, node: string, port: string) => page.evaluate(([node, port]) => (window as unknown as Core).__ojCore.session.patch.nodes.get(node!)?.sets.get(port!), [node, port]);
/** What the fader gives, as the map keeps it. */
const kept = async (page: Page, output: string) => Number(new RegExp(`${output}=[^ "]*~([\\d.]+)`).exec(await set(page, 'keys', 'map') ?? '')?.[1]);

async function say(page: Page, words: string): Promise<void> {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
}

test('the fader is the loudness of what the keys play, what they leave stays as loud, and a knob given by hand stays put', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    const midi = new VirtualMidiInput(page);
    await page.goto('/?core=web');
    const synth = page.locator('[data-canvas-node-root="synth"]');
    await expect(synth).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 450);
    await midi.turn(74, 60, 61);
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');

    // Knob 2 is given to the synth's room by hand.
    await synth.click({ position: { x: 12, y: 12 } });
    await page.keyboard.press('e');
    await say(page, 'midi learn');
    await synth.getByRole('slider', { name: 'Room', exact: true }).click();
    await midi.turn(71, 20, 90);
    await expect.poll(() => wire(page, 'synth.room')).toMatch(/^keys\.k/);
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    const room = await wire(page, 'synth.room');

    // The fader comes down, and in the same moment the keys go on to a piano.
    await midi.turn(14, 127, 50);
    await say(page, 'piano');
    await expect.poll(() => wire(page, 'piano.level')).toBe('keys.f1');
    const left = Number(await set(page, 'synth', 'level'));
    expect(left).toBeGreaterThan(0.3);
    expect(left).toBeLessThan(0.5);
    expect(await wire(page, 'synth.level')).toBeUndefined();
    expect(await wire(page, 'synth.room')).toBe(room);
    // The piano is as loud as it was made until the fader moves, also once the hand has rested.
    await page.waitForTimeout(1200);
    expect(await kept(page, 'f1')).toBe(1);

    // Back to the synth, as loud as it was left; and undone, the piano is gone and the synth no louder.
    await synth.click({ position: { x: 12, y: 12 } });
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');
    expect(await kept(page, 'f1')).toBeCloseTo(left, 3);
    await page.keyboard.press('Control+z');
    await expect(page.locator('[data-canvas-node-root="piano"]')).toHaveCount(0);
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');
    expect(await kept(page, 'f1')).toBeCloseTo(left, 3);
    expect(await wire(page, 'synth.room')).toBe(room);
});
