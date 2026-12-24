import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { loudness } from './journeys/coreSupport';

/** Chopping a sample and a DJ's three knobs, with a real mouse on the page's own engine. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> }; __ojCore?: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } };

const edit = (page: Page, lines: string) => page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok, text }) => (ok ? '' : text)), lines);

/** A sound file of so many seconds, one sample of it at a time. */
function wav(seconds: number, sample: (time: number) => number): Buffer {
    const rate = 48_000;
    const frames = seconds * rate;
    const file = Buffer.alloc(44 + frames * 2);
    file.write('RIFF', 0);
    file.writeUInt32LE(36 + frames * 2, 4);
    file.write('WAVEfmt ', 8);
    file.writeUInt32LE(16, 16);
    file.writeUInt16LE(1, 20);
    file.writeUInt16LE(1, 22);
    file.writeUInt32LE(rate, 24);
    file.writeUInt32LE(rate * 2, 28);
    file.writeUInt16LE(2, 32);
    file.writeUInt16LE(16, 34);
    file.write('data', 36);
    file.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) file.writeInt16LE(Math.round(sample(i / rate) * 32_767), 44 + i * 2);
    return file;
}

/** Twelve seconds: a tone in the first half and nothing in the second. */
const halfATone = () => wav(12, (time) => (time < 6 ? Math.sin(time * 2 * Math.PI * 220) / 2 : 0));

/** Silence, and then a knock at each of these seconds. */
const KNOCKS = [0.5, 1, 1.25, 2];
const knocks = () => wav(3, (time) => KNOCKS.reduce((sum, at) => sum + (time < at ? 0 : Math.exp(-30 * (time - at)) * Math.sin((time - at) * 2 * Math.PI * 180) * 0.7), 0));

test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
});

test('a piece of a chopped sample sounds under the hand, and only its own part', async ({ page }) => {
    expect(await edit(page, 'node chop audio.slicer slices=4\nwire chop.audio -> out.audio')).toBe('');
    const card = page.locator('[data-canvas-node-root="chop"]');
    await card.locator('input[type="file"]').setInputFiles({ name: 'break.wav', mimeType: 'audio/wav', buffer: halfATone() });
    const pieces = card.locator('[data-piece]');
    await expect(pieces).toHaveCount(4);
    // As it is laid out, whatever the canvas does.
    const tall = () => card.locator('.oj-node').first().evaluate((node: HTMLElement) => node.offsetHeight);
    const shut = await tall();
    const press = async (piece: number) => {
        const box = (await pieces.nth(piece).boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.up();
    };
    // The second piece has the tone. A press is enough: it plays to its own end.
    await press(1);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.02);
    // The last one has nothing, and stops the one before it, which had three seconds to go.
    await press(3);
    await expect.poll(() => loudness(page), { timeout: 2_000 }).toBeLessThan(0.002);
    // Played, the card stays as it is: the next piece is where the hand expects it.
    await page.waitForTimeout(400);
    expect(await tall()).toBe(shut);
    // More pieces, more lines.
    expect(await edit(page, 'set chop.slices 16')).toBe('');
    await expect(pieces).toHaveCount(16);
});

test('a beat is cut at its hits, from the first one on', async ({ page }) => {
    expect(await edit(page, 'node chop audio.slicer\nwire chop.audio -> out.audio')).toBe('');
    const card = page.locator('[data-canvas-node-root="chop"]');
    await card.locator('input[type="file"]').setInputFiles({ name: 'knocks.wav', mimeType: 'audio/wav', buffer: knocks() });
    const pieces = card.locator('[data-piece]');
    await expect(pieces).toHaveCount(KNOCKS.length);
    const starts = await pieces.evaluateAll((all) => all.map((one) => (parseFloat((one as HTMLElement).style.left) / 100) * 3));
    for (const [piece, at] of KNOCKS.entries()) expect(Math.abs(starts[piece]! - at)).toBeLessThan(0.01);
    // Fewer pieces are the strongest hits still; even ones are asked for.
    expect(await edit(page, 'set chop.slices 2')).toBe('');
    await expect(pieces).toHaveCount(2);
    expect(await edit(page, 'set chop.slices 8\nset chop.even 1')).toBe('');
    await expect(pieces).toHaveCount(8);
});

test("a DJ's bass is pulled out on the picture", async ({ page }) => {
    expect(await edit(page, 'node deck audio.sine freq=60\nnode eq audio.isolator\nwire deck.audio -> eq.audio\nwire eq.audio -> out.audio')).toBe('');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.05);
    const picture = page.locator('[data-canvas-node-root="eq"] [data-sound-picture]');
    const box = (await picture.boundingBox())!;
    const bead = (await picture.locator('[data-bead="0"]').boundingBox())!;
    await page.mouse.move(bead.x + bead.width / 2, bead.y + bead.height / 2);
    await page.mouse.down();
    await page.mouse.move(bead.x + bead.width / 2, box.y + box.height + 40, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => loudness(page)).toBeLessThan(0.005);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.05);
});

test('the song takes the bass out over a bar, in a set that had no track', async ({ page }) => {
    expect(await edit(page, 'node deck audio.sine freq=60\nnode eq audio.isolator\nwire deck.audio -> eq.audio\nwire eq.audio -> out.audio')).toBe('');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.05);
    expect(await edit(page, 'automate eq.low 1=1 2=0\nplay 1')).toBe('');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.005);
});
