import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim, VirtualMidiInput } from './helpers/midi';
import { endPlaying, loudness, needsPageCore } from './journeys/coreSupport';

/** Whoever presses a key of a MIDI keyboard hears something, or sees at once why not. */

needsPageCore();

type Core = { __ojCore: { session: { patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };
const kinds = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.nodes.values()].map(({ kind }) => kind).sort());
const edit = (page: Page, lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), lines);

/** Hold a key until it is heard. */
async function heard(page: Page, midi: VirtualMidiInput): Promise<void> {
    const key = midi.note(60, 110, 1200);
    await expect.poll(() => loudness(page), 'the key is heard').toBeGreaterThan(0.01);
    await key;
}

test.beforeEach(async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 450);
});

test('a song with nothing free for it gives the keyboard a synth of its own, and one undo takes all of it away', async ({ page }) => {
    const midi = new VirtualMidiInput(page);
    const song = ['node steps note.steps', 'node kit audio.drums', 'wire steps.notes -> kit.notes', 'wire kit.audio -> out.audio'];
    expect(await edit(page, ['del keys', 'del synth', ...song])).toBe(true);
    const before = await kinds(page);
    await heard(page, midi);
    expect(await kinds(page)).toEqual(expect.arrayContaining(['instrument.synth', 'midi.in']));
    await page.keyboard.press('Control+z');
    await expect.poll(() => kinds(page)).toEqual(before);
    // Taken away, it is back with the next key, and a knob brings nothing.
    await midi.turn(74, 60, 80);
    expect(await kinds(page)).toEqual(before);
    await heard(page, midi);
});

test('on an empty canvas the first key brings cards that are seen whole, above the timeline', async ({ page }) => {
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(0);
    await heard(page, new VirtualMidiInput(page));
    const cards = page.locator('[data-canvas-node-root] > *:first-child');
    await expect(cards).toHaveCount(3);
    const dock = await page.locator('.oj-dock-edge').first().boundingBox();
    await expect.poll(async () => {
        const boxes = await cards.evaluateAll((all) => all.map((card) => card.getBoundingClientRect().bottom));
        return Math.max(...boxes) < dock!.y;
    }).toBe(true);
});

test('a keyboard with no cable in it shows where one is missing while it is played, and leaves nothing on the timeline', async ({ page }) => {
    const midi = new VirtualMidiInput(page);
    await heard(page, midi);
    await page.locator('[data-canvas-node-root="synth"]').click({ position: { x: 20, y: 10 } });
    await page.keyboard.press('Delete');
    await expect.poll(() => kinds(page)).toEqual(['audio.out', 'midi.in']);
    const socket = page.locator('[data-canvas-node-root="keys"] [data-port-id="notes"]');
    await expect(socket).not.toHaveAttribute('data-port-unheard');
    const key = midi.note(64, 110, 1200);
    await expect(socket).toHaveAttribute('data-port-unheard');
    await key;
    await expect(socket).not.toHaveAttribute('data-port-unheard');
    // Nobody heard its notes, so Play makes no track of them, and no synth to play them.
    await endPlaying(page);
    await page.keyboard.press('Space');
    await expect(page.locator('.oj-transport__position').first()).not.toHaveText(/^1\.1/, { timeout: 5000 });
    await page.keyboard.press('Space');
    expect(await kinds(page)).toEqual(['audio.out', 'ctl.transport', 'midi.in']);
    await page.keyboard.press('Control+z');
    await expect.poll(() => kinds(page), 'the synth is back').toContain('instrument.synth');
    await heard(page, midi);
});
