import { readdirSync, readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { midiBytes, track } from '../src/song/__tests__/midiBytes';
import { activateCore, needsPageCore } from './journeys/coreSupport';

/**
 * Add-ons in a page: a dropped file waits as an outline until its add-on is
 * added, "Always" stops the asking, and the timeline goes and comes back with
 * its key. The engine's side is `core/oj/tests/addons.rs`.
 */
needsPageCore();

const BYTES = 'core/examples/soundfont.oj.blobs';
const piano = readFileSync(`${BYTES}/${readdirSync(BYTES)[0]}`).toString('base64');

/** The page's own connection to its engine (`coreGraph.ts`). */
type Core = { session: { status: string; patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> }; layout: { nodes: Map<string, { sets: Map<string, string> }> }; request(line: string): Promise<unknown>; edit(lines: string[]): Promise<unknown> } };
declare global {
    interface Window { __ojCore?: Core }
}

/** How many nodes the project has, as the engine says it. */
const nodes = (page: Page) => page.evaluate(() => window.__ojCore!.session.patch.nodes.size);

/** Ask the engine something, as a terminal or an agent would. */
const tell = (page: Page, line: string) => page.evaluate(async (said) => { await window.__ojCore!.session.request(said); }, line);

/** Let a file go at a point of the canvas, or in the middle of what `on` finds. */
async function drop(page: Page, name: string, at: { x: number; y: number }, bytes = piano, on = '.node-canvas') {
    await page.evaluate(({ name, bytes, at, on }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))], name));
        const target = document.querySelector(on)!;
        for (const type of ['dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: at.x, clientY: at.y }));
    }, { name, bytes, at, on });
}

test('a dropped file asks for its add-on once, and never again after Always', async ({ page }) => {
    await activateCore(page);
    const ask = page.locator('.addon-ask');
    const before = await nodes(page);
    await drop(page, 'piano.sf2', { x: 420, y: 200 });
    await expect(ask).toContainText('piano.sf2');
    await page.keyboard.press('Escape');
    await expect(ask).toHaveCount(0);
    await expect.poll(() => nodes(page)).toBe(before);

    await drop(page, 'piano.sf2', { x: 420, y: 200 });
    await ask.getByRole('button', { name: 'Always' }).click();
    await expect(ask).toHaveCount(0);
    await expect.poll(() => nodes(page)).toBe(before + 1);
    await tell(page, 'addon remove soundfonts');
    await drop(page, 'piano.sf2', { x: 760, y: 200 });
    await expect.poll(() => nodes(page)).toBe(before + 2);
    await expect(ask).toHaveCount(0);
});

test('a dropped patch asks once for all it needs and lands wired, and one undo takes it back', async ({ page }) => {
    await activateCore(page);
    const ask = page.locator('.addon-ask');
    const before = await nodes(page);
    await drop(page, 'wobble.oj', { x: 300, y: 120 }, readFileSync('core/examples/wobble.oj').toString('base64'));
    await ask.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(ask).toHaveCount(0);
    await expect.poll(() => nodes(page)).toBe(before + 5);
    const cutoff = () => page.evaluate(() => {
        const { nodes, wires } = window.__ojCore!.session.patch;
        const kindOf = (ref?: string) => nodes.get(ref?.split('.')[0] ?? '')?.kind;
        return [...wires].filter(([to]) => kindOf(to) === 'audio.lowpass').map(([to, from]) => `${kindOf(from)} -> ${to.split('.')[1]}`).sort();
    });
    await expect.poll(cutoff).toEqual(['audio.saw -> audio', 'ctl.scale -> cutoff']);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => nodes(page)).toBe(before);
});

test('a file nothing opens says so and makes nothing', async ({ page }) => {
    await activateCore(page);
    const before = await nodes(page);
    await drop(page, 'scene.blend', { x: 420, y: 200 });
    await expect(page.locator('.addon-ask')).toHaveText('Nothing opens .blend yet');
    await expect.poll(() => nodes(page)).toBe(before);
});

test('the timeline taken out leaves with its key, also after a reload, and comes back up', async ({ page }) => {
    await activateCore(page);
    const edge = page.locator('.oj-dock-edge');
    await expect(edge).toHaveCount(1);
    await tell(page, 'addon remove timeline');
    await expect(edge).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(edge).toHaveCount(0);
    await page.reload();
    await expect.poll(() => page.evaluate(() => window.__ojCore?.session.status)).toBe('live');
    await expect(edge).toHaveCount(0);
    await tell(page, 'addon add timeline');
    await expect(edge).toHaveCount(1);
});

test('a right-click finds a node by its name and brings its add-on, and on a chosen cable it goes in between', async ({ page }) => {
    await activateCore(page);
    const wiring = () => page.evaluate(() => {
        const { nodes, wires } = window.__ojCore!.session.patch;
        const reverb = [...nodes].find(([, node]) => node.kind === 'audio.reverb')?.[0];
        return { reverb, fed: [...wires.keys()].some((to) => to.startsWith(`${reverb}.`)), feeds: [...wires.values()].some((from) => from.startsWith(`${reverb}.`)) };
    });
    const before = await nodes(page);
    const canvas = page.locator('.node-canvas');
    const words = page.locator('.ask-field__words textarea');

    await canvas.click({ button: 'right', position: { x: 120, y: 120 } });
    await expect(page.getByRole('menu')).toHaveCount(0);
    await words.fill('reverb');
    await words.press('Enter');
    await expect.poll(wiring).toEqual({ reverb: expect.any(String), fed: false, feeds: false });
    await page.keyboard.press('Control+z');
    await expect.poll(() => nodes(page)).toBe(before);

    await page.evaluate(async () => { await window.__ojCore!.session.edit(['node hum audio.sine', 'node end audio.out', 'wire hum.audio -> end.audio']); });
    const cable = page.locator('.oj-cable-group:has(.oj-cable--audio) .oj-cable__hit').last();
    await expect(cable).toBeAttached();
    await cable.dispatchEvent('click');
    await page.keyboard.press('Control+k');
    await words.fill('reverb');
    await words.press('Enter');
    await expect.poll(wiring).toEqual({ reverb: expect.any(String), fed: true, feeds: true });

    // The cards it joins made room, and undo puts them back.
    const card = async (id: string) => (await page.locator(`[data-canvas-node-root="${id}"] .oj-node`).first().boundingBox())!;
    const reverb = (await wiring()).reverb!;
    await expect.poll(async () => {
        const [from, on, to] = [await card('hum'), await card(reverb), await card('end')];
        return from.x + from.width < on.x && on.x + on.width < to.x;
    }).toBe(true);
    const places = () => page.evaluate(() => ['hum', 'end'].map((id) => [...window.__ojCore!.session.layout.nodes.get(id)?.sets ?? []].filter(([key]) => key === 'x' || key === 'y')));
    const roomy = await places();
    await page.keyboard.press('Control+z');
    await expect.poll(wiring).toEqual({ reverb: undefined, fed: false, feeds: false });
    expect(await places()).not.toEqual(roomy);
});

test('a MIDI file goes into the song: onto the instrument it is let go on, else on tracks of its own', async ({ page }) => {
    await activateCore(page);
    const bass = track([0, 0xc0, 33], [0, 0x90, 36, 100], [96, 0x80, 36, 0]);
    const drums = track([0, 0x99, 38, 90], [24, 0x89, 38, 0]);
    const midi = (...parts: number[][]) => Buffer.from(midiBytes(parts)).toString('base64');
    const clips = page.locator('.arrangement-clip');
    await page.evaluate(async () => { await window.__ojCore!.session.edit(['node hands keys.in', 'node tune audio.poly', 'wire hands.notes -> tune.notes']); });
    const card = '[data-canvas-node-root="tune"]';
    await expect(page.locator(card)).toBeVisible();
    const before = await nodes(page);

    // The synth plays it: a track for it, and no other instrument.
    await drop(page, 'riff.mid', { x: 420, y: 200 }, midi(bass), card);
    await expect(clips).toHaveCount(1);
    await expect(page.locator('.addon-ask')).toHaveCount(0);
    expect(await page.evaluate(() => [...window.__ojCore!.session.patch.nodes.values()].filter(({ kind }) => kind === 'audio.voice').length)).toBe(0);

    // Two parts bring an instrument each; without the timeline it is asked for first.
    await tell(page, 'addon remove timeline');
    await expect(page.locator('.oj-dock-edge')).toHaveCount(0);
    await drop(page, 'song.mid', { x: 420, y: 60 }, midi(bass, drums));
    await page.locator('.addon-ask').getByRole('button', { name: 'Add' }).click();
    await expect(clips).toHaveCount(3);
    await expect(page.locator('.addon-ask')).toHaveCount(0);
    await expect.poll(() => nodes(page)).toBeGreaterThan(before + 1);

    // One step back takes the whole file out again.
    await page.keyboard.press('Control+z');
    await expect(clips).toHaveCount(1);
});

test('a WebP is a picture like any other, and one the browser cannot read says so', async ({ page }) => {
    await activateCore(page);
    const webp = await page.evaluate(() => {
        const canvas = document.createElement('canvas');
        [canvas.width, canvas.height] = [64, 40];
        const draw = canvas.getContext('2d')!;
        draw.fillStyle = 'red';
        draw.fillRect(0, 0, 64, 40);
        return canvas.toDataURL('image/webp').split(',')[1]!;
    });
    await drop(page, 'poster.webp', { x: 420, y: 200 }, webp);
    await page.locator('.addon-ask').getByRole('button', { name: 'Always' }).click();
    // The engine read it: its card shows a picture of that shape.
    await expect(page.locator('.core-photo-card canvas')).toBeVisible();
    await expect(page.locator('.core-photo-card__frame')).toHaveAttribute('style', /1\.6/);

    const before = await nodes(page);
    await drop(page, 'IMG_1.HEIC', { x: 760, y: 200 }, Buffer.from('not a picture').toString('base64'));
    await expect(page.locator('.addon-ask')).toContainText('save it as a PNG or JPEG');
    expect(await nodes(page)).toBe(before);
});
