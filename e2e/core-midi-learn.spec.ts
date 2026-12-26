import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim, VirtualMidiInput } from './helpers/midi';
import { needsPageCore } from './journeys/coreSupport';

/** Controls of a device given to dials and buttons by name of what musicians know: "MIDI learn". */

needsPageCore();

type Core = { __ojCore: { session: { patch: { wires: Map<string, string>; nodes: Map<string, { sets: Map<string, string> }> } } } };
const wire = (page: Page, to: string) => page.evaluate((to) => (window as unknown as Core).__ojCore.session.patch.wires.get(to), to);
const does = (page: Page) => page.evaluate(() => (window as unknown as Core).__ojCore.session.patch.nodes.get('keys')?.sets.get('does') ?? '');

async function learn(page: Page, words = 'midi learn'): Promise<void> {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
}

/** What is pressed waits only once it is on: the list of devices is read first. */
async function learning(page: Page): Promise<void> {
    await learn(page);
    await expect(page.locator('[data-learning]')).toHaveCount(1);
}

test('a dial and a button wait for a control of the device, one after the other, and do nothing else', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    const midi = new VirtualMidiInput(page);
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.goto('/?core=web');
    const synth = page.locator('[data-canvas-node-root="synth"]');
    await expect(synth).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 450);
    await midi.turn(14, 0, 127);
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');

    await synth.click({ position: { x: 12, y: 12 } });
    await page.keyboard.press('e');
    const dial = synth.getByRole('slider', { name: 'Level', exact: true });
    await expect(dial).toBeVisible();
    await learn(page);
    const says = page.getByText('Press a dial or a button, then move a control');
    await expect(says).toBeVisible();
    await expect(page.getByRole('button', { name: 'Metronome', exact: true })).toBeVisible();
    if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: process.env.SHOT }); }

    const at = await dial.getAttribute('aria-valuenow');
    await dial.click();
    await expect(page.locator('[data-dial="level"][data-waits]')).toHaveCount(1);
    expect(await dial.getAttribute('aria-valuenow')).toBe(at);
    await midi.turn(15, 20, 90);
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f2');
    await expect(page.locator('[data-waits]')).toHaveCount(0);

    // The knob that is still moving is not taken from the dial it was just given.
    const room = synth.getByRole('slider', { name: 'Room', exact: true });
    const turning = midi.turn(74, 0, 127, 1500);
    await page.waitForTimeout(200);
    await room.click();
    await turning;
    await expect(page.locator('[data-dial="room"][data-waits]')).toHaveCount(1);
    await page.waitForTimeout(500);
    await midi.turn(74, 127, 60);
    await expect(page.locator('[data-waits]')).toHaveCount(0);
    await expect.poll(() => wire(page, 'synth.room')).toMatch(/^keys\.k/);

    // The button waits, and is not pressed.
    const click = page.getByRole('button', { name: 'Metronome', exact: true });
    await click.click();
    await expect(click).toHaveAttribute('data-waits', '');
    await expect(click).toHaveAttribute('aria-pressed', 'false');
    await midi.note(36, 100, 60, 9);
    await expect.poll(() => does(page)).toMatch(/click=/);
    await expect(click).toHaveAttribute('aria-pressed', 'false');

    // A track that is switched on and off by a pad.
    await page.evaluate(() => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<unknown> } }).__openjammerE2E.agentTool('edit', { lines: 'track Riff -> synth\nnotes Riff 1 x2 C3 E3' }));
    const mute = page.getByRole('button', { name: 'Mute Riff' });
    await mute.click();
    await midi.note(37, 100, 60, 9);
    await expect.poll(() => does(page)).toMatch(/mute\./);
    await expect(mute).toHaveAttribute('aria-pressed', 'false');

    // Over: the pad presses the button.
    await page.keyboard.press('Escape');
    await expect(says).toHaveCount(0);
    await midi.note(37, 100, 60, 9);
    await expect(mute).toHaveAttribute('aria-pressed', 'true');
    await midi.note(37, 100, 60, 9);
    await expect(mute).toHaveAttribute('aria-pressed', 'false');
    await midi.note(36, 100, 60, 9);
    await expect(click).toHaveAttribute('aria-pressed', 'true');

    // Record has no button on the screen to give a pad to. The one of the device records, and ends the take.
    expect(await does(page)).toMatch(/record=108\b/);
    const rolls = page.locator('.oj-transport__play');
    // A button is all the way down and up again, with nothing between.
    const press = () => midi.turn(108, 127, 0, 20);
    await press();
    await expect(rolls).toHaveAttribute('aria-label', 'Stop');
    // Until the song is on its way, another press would end the take before it began, and does nothing.
    await page.waitForTimeout(400);
    await press();
    await expect(rolls).toHaveAttribute('aria-label', 'Play');
});

test('without a device it says so, and nothing waits', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await learn(page, 'assign a knob');
    await expect(page.getByText(/No MIDI controller is plugged in|does not let this page use MIDI/)).toBeVisible();
    await expect(page.locator('[data-learning]')).toHaveCount(0);
});

test('a pad records on a looper, and hit again while its button waits it does not', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    const midi = new VirtualMidiInput(page);
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 450);
    await midi.turn(14, 0, 127);
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');
    await learn(page, 'looper');
    const loop = page.locator('[data-looper-state]');
    await expect(loop).toHaveAttribute('data-looper-state', '0');

    await learning(page);
    const record = page.locator('[data-looper-press]');
    await record.click();
    await expect(page.locator('[data-dial="press"][data-waits]')).toHaveCount(1);
    await expect(loop).toHaveAttribute('data-looper-state', '0');
    // A knob presses nothing.
    await midi.turn(71, 0, 60);
    await expect(page.locator('[data-waits]')).toHaveCount(1);
    await midi.note(38, 100, 60, 9);
    await expect(page.locator('[data-waits]')).toHaveCount(0);
    const wired = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires.values()].includes('keys.p3'));
    await expect.poll(wired).toBe(true);
    await page.keyboard.press('Escape');
    await expect(loop).toHaveAttribute('data-looper-state', '0');
    await midi.note(38, 100, 60, 9);
    await expect(loop).toHaveAttribute('data-looper-state', '2');
    await midi.note(38, 100, 60, 9);
    await expect(loop).not.toHaveAttribute('data-looper-state', '2');

    await learning(page);
    await record.click();
    await midi.note(38, 100, 60, 9);
    await expect.poll(wired).toBe(false);
});

test('a pad has one job: given another it leaves the first, and one undo gives that back', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    const midi = new VirtualMidiInput(page);
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 450);
    await midi.turn(14, 0, 127);
    await expect.poll(() => wire(page, 'synth.level')).toBe('keys.f1');
    await learn(page, 'looper');
    const state = page.locator('[data-looper-state]');
    await expect(state).toHaveAttribute('data-looper-state', '0');
    const wired = () => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires.values()].includes('keys.p3'));

    // First the metronome, then the looper's record.
    await learning(page);
    const click = page.getByRole('button', { name: 'Metronome', exact: true });
    await click.click();
    await midi.note(38, 100, 60, 9);
    await expect.poll(() => does(page)).toMatch(/click=n38/);
    await page.locator('[data-looper-press]').click();
    await midi.note(38, 100, 60, 9);
    await expect.poll(wired).toBe(true);
    await expect.poll(() => does(page)).not.toMatch(/n38/);
    await expect(click).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Escape');

    await page.keyboard.press('Control+z');
    await expect.poll(wired).toBe(false);
    await expect.poll(() => does(page)).toMatch(/click=n38/);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(wired).toBe(true);

    // And back: the cable goes with the button it pressed.
    await learning(page);
    await click.click();
    await midi.note(38, 100, 60, 9);
    await expect.poll(() => does(page)).toMatch(/click=n38/);
    await expect.poll(wired).toBe(false);
    // The hit still came to the looper by its old cable: that take is called off.
    await expect(state).toHaveAttribute('data-looper-state', '0');
    await page.waitForTimeout(400);
    await expect(state).toHaveAttribute('data-looper-state', '0');
});

test('the modulation strip plays the instrument, until it is given to a dial', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    const midi = new VirtualMidiInput(page);
    await page.setViewportSize({ width: 1440, height: 1200 });
    await page.goto('/?core=web');
    const synth = page.locator('[data-canvas-node-root="synth"]');
    await expect(synth).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 450);
    await midi.turn(1, 0, 127);
    await expect.poll(() => wire(page, 'synth.wheel')).toBe('keys.wheel');
    expect(await wire(page, 'synth.bend')).toBe('keys.bend');
    if (process.env.SHOT) { await page.waitForTimeout(600); await page.screenshot({ path: process.env.SHOT }); }

    await synth.click({ position: { x: 12, y: 12 } });
    await page.keyboard.press('e');
    await learning(page);
    await synth.getByRole('slider', { name: 'Room', exact: true }).click();
    await midi.turn(1, 0, 90);
    await expect.poll(() => wire(page, 'synth.room')).toMatch(/^keys\./);
    expect(await wire(page, 'synth.wheel')).toBeUndefined();
    expect(await wire(page, 'synth.bend')).toBe('keys.bend');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+z');
    await expect.poll(() => wire(page, 'synth.wheel')).toBe('keys.wheel');
});
