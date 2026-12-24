import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim, VirtualMidiInput } from './helpers/midi';
import { loudness, needsPageCore } from './journeys/coreSupport';

/** Electronic drums that are plugged in play drums, from the first hit. */

needsPageCore();

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> } } } };
const patch = (page: Page) => page.evaluate(() => {
    const { nodes, wires } = (window as unknown as Core).__ojCore.session.patch;
    return { kinds: [...nodes.values()].map(({ kind }) => kind).sort(), wires: [...wires].map(([to, from]) => `${from} -> ${to}`) };
});
const DRUMS = 9;

test('the first hit brings a drum kit and is heard, and the hi-hat pedal turns no dial', async ({ page }) => {
    await installWebMidiShim(page, { name: 'TD-17', granted: true });
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 450);
    const before = await patch(page);
    const drums = new VirtualMidiInput(page);
    // As a module sends it: where the pedal is, the hit, and a tenth of a second later its end.
    const foot = (value: number) => page.evaluate((bytes) => (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi.send(bytes), [0xb0 | DRUMS, 4, value]);
    await foot(90);
    await drums.note(38, 110, 5, DRUMS);
    await expect.poll(() => loudness(page), 'the hit that brought the kit is heard').toBeGreaterThan(0.005);
    const after = await patch(page);
    expect(after.kinds).toEqual([...before.kinds, 'audio.mix', 'instrument.drums', 'midi.in'].sort());
    const added = after.wires.filter((wire) => !before.wires.includes(wire) && wire.includes('.pads'));
    expect(added).toHaveLength(1);
    // Pedal and hits go on: nothing of the kit is turned by them.
    for (const [key, value] of [[36, 0], [46, 20], [42, 90], [49, 45]] as const) {
        await foot(value);
        await drums.note(key, 100, 60, DRUMS);
    }
    await page.waitForTimeout(1200);
    expect((await patch(page)).wires).toEqual(after.wires);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await patch(page)).kinds).toEqual(before.kinds);
});
