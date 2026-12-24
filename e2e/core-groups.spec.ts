import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { newFromExample } from './helpers/newFromExample';
import { loudness, settleField, showArrangement } from './journeys/coreSupport';

/**
 * Tracks that go together: put on one another with a real mouse, and heard on
 * the page's own engine through the level, the mute and the solo of the group.
 */

interface Track { id: string; name?: string; into?: string; gainDb?: number; clips: unknown[] }
type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }>; snapshot(): { tracks: Track[] }; graphSnapshot(): { connections: { sourceNodeId: string; targetNodeId: string }[] } } };
/** The cables of sound the canvas shows, each from card to card and none inside one: the keyboard goes along with the lane that is chosen. */
const cables = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().connections.map(({ sourceNodeId, targetNodeId }) => `${sourceNodeId} > ${targetNodeId}`).filter((cable) => !cable.startsWith('keys ') && !cable.includes('/')).sort());

const lanes = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks.map(({ into, name, clips }, _, all) => `${name}${into ? `<${all.find((track) => track.id === into)?.name}` : ''}${clips.length ? '' : '*'}`).join(' '));
const heads = (page: Page) => page.locator('.arrangement-track__header');
const head = (page: Page, name: string) => heads(page).filter({ has: page.locator('.arrangement-track__name', { hasText: new RegExp(`^${name}$`) }) });

/** Wait until every lane is where it stays: none folds or unfolds, and the heads lie still for a while, however slow the machine draws. */
async function lanesStill(page: Page) {
    await expect(page.locator('.arrangement-track.is-folding')).toHaveCount(0);
    await page.evaluate(() => new Promise<void>((resolve) => {
        const places = () => [...document.querySelectorAll('.arrangement-track__header')].map((head) => { const { top, height } = head.getBoundingClientRect(); return `${top},${height}`; }).join(' ');
        let last = places();
        let since = performance.now();
        let frames = 0;
        const look = () => {
            const now = places();
            if (now !== last) { last = now; since = performance.now(); frames = 0; }
            if (++frames > 5 && performance.now() - since > 200) resolve();
            else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    }));
}

/** Carry the lane `name` to a place in the lane `to` and let it go there, after `stands` ms. */
async function carry(page: Page, name: string, to: string, part: number, stands = 0) {
    await lanesStill(page);
    const from = (await head(page, name).boundingBox())!;
    const over = (await head(page, to).boundingBox())!;
    const x = from.x + 90;
    await page.mouse.move(x, from.y + 14);
    await page.mouse.down();
    await page.mouse.move(x, from.y + 24, { steps: 2 });
    await page.mouse.move(x, over.y + over.height * part, { steps: 8 });
    if (stands) await page.waitForTimeout(stands);
    await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
    // Room for five lanes in the dock.
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    // Three instruments that hold a chord for eight bars, so that each is as loud all the way.
    const lines = ['node b audio.poly', 'wire b.audio -> out.audio', 'node c audio.poly', 'wire c.audio -> out.audio',
        'track one -> synth', 'track two -> b', 'track three -> c', 'notes one 1 x8 C3:4', 'notes two 1 x8 G3:4', 'notes three 1 x8 E4:4'].join('\n');
    expect(await page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines)).toBe(true);
    await showArrangement(page);
    await expect(heads(page)).toHaveCount(3);
    await settleField(page);
    expect(await lanes(page)).toBe('One Two Three');
});

test('one track held on another goes together with it, and one level turns them both', async ({ page }) => {
    await carry(page, 'Two', 'One', 0.5, 600);
    await expect.poll(() => lanes(page)).toBe('One + Two* One<One + Two Two<One + Two Three');
    const group = head(page, 'One \\+ Two');
    // Three is out of the way, so that what is heard is the group.
    await head(page, 'Three').hover();
    await head(page, 'Three').getByRole('button', { name: /^Mute/ }).click();
    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.005);
    await page.waitForTimeout(500);
    const full = await loudness(page);
    // Pulled to the left as far as it goes, by its foot: its top may be under the ruler.
    const box = (await group.boundingBox())!;
    await page.mouse.move(box.x + 105, box.y + 64);
    await page.mouse.down();
    await page.mouse.move(2, box.y + 64, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeLessThan(full / 50);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(full / 2);
    // Its mute holds all in it, and a solo inside it is heard through it.
    await group.hover();
    await group.getByRole('button', { name: /^Mute/ }).click();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeLessThan(full / 50);
    await group.getByRole('button', { name: /^Mute/ }).click();
    await head(page, 'One').hover();
    await head(page, 'One').getByRole('button', { name: /^Solo/ }).click();
    await page.waitForTimeout(600);
    const alone = await loudness(page);
    expect(alone).toBeGreaterThan(full / 8);
    expect(alone).toBeLessThan(full);
});

test('the canvas shows the same cables, and undo takes the group away again', async ({ page }) => {
    const before = await cables(page);
    expect(before).toHaveLength(3);
    for (const name of ['One', 'Two', 'Three']) await head(page, name).click({ position: { x: 90, y: 14 }, modifiers: name === 'One' ? [] : ['ControlOrMeta'] });
    await page.keyboard.press('ControlOrMeta+g');
    await expect.poll(() => lanes(page)).toBe('One +2* One<One +2 Two<One +2 Three<One +2');
    await page.waitForTimeout(300);
    expect(await cables(page)).toEqual(before);
    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.005);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => lanes(page)).toBe('One Two Three');
    await page.waitForTimeout(400);
    expect(await loudness(page)).toBeGreaterThan(0.005);
    expect(await cables(page)).toEqual(before);
});

test('a folded group is one lane: a stretch of it is a stretch of all in it', async ({ page }) => {
    await carry(page, 'Two', 'One', 0.5, 600);
    await expect(heads(page)).toHaveCount(4);
    await head(page, 'One \\+ Two').getByRole('button', { name: /^Fold/ }).click();
    await expect(heads(page)).toHaveCount(2);
    // Pulled over the first bar or so, and deleted.
    const lane = (await page.locator('.arrangement-track .arrangement-lane').first().boundingBox())!;
    await page.mouse.move(lane.x + 4, lane.y + 60);
    await page.mouse.down();
    await page.mouse.move(lane.x + 150, lane.y + 60, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.press('Delete');
    const starts = () => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.snapshot().tracks.flatMap(({ clips }) => (clips as { startTick: number }[]).slice(0, 1).map(({ startTick }) => startTick > 0)));
    await expect.poll(starts).toEqual([true, true, false]);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(starts).toEqual([false, false, false]);
    // A track let go on its lower half lies behind all of it, and is not in it.
    await page.locator('.arrangement-lane').first().dblclick({ position: { x: 700, y: 60 } });
    await expect(heads(page)).toHaveCount(4);
    // Its lanes come out under it.
    await carry(page, 'Two', 'Three', 0.9);
    await expect.poll(() => lanes(page)).toBe('One + Two* One<One + Two Three Two');
});

test('an effect added to a group is on all in it, before its level, and stays with them when it is taken apart', async ({ page }) => {
    await carry(page, 'Two', 'One', 0.5, 600);
    await expect(heads(page)).toHaveCount(4);
    const group = head(page, 'One \\+ Two');
    await group.click({ position: { x: 105, y: 14 } });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('reverb');
    await expect(page.getByRole('option', { name: 'Reverb' }).first()).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-canvas-node-root]', { hasText: 'Reverb' })).toBeVisible();
    const wet = await cables(page);
    expect(wet.filter((cable) => / > .*reverb/.test(cable))).toHaveLength(2);
    expect(wet.filter((cable) => /reverb.* > out$/.test(cable))).toHaveLength(1);
    // Three is out of the way. The mute of the group is behind the reverb: no tail is left.
    await head(page, 'Three').hover();
    await head(page, 'Three').getByRole('button', { name: /^Mute/ }).click();
    await page.locator('.oj-transport__play').click();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.005);
    await page.waitForTimeout(500);
    await group.hover();
    await group.getByRole('button', { name: /^Mute/ }).click();
    await page.waitForTimeout(300);
    expect(await loudness(page)).toBeLessThan(0.0005);
    await group.getByRole('button', { name: /^Mute/ }).click();
    await expect.poll(() => loudness(page), { timeout: 5_000 }).toBeGreaterThan(0.005);
    await page.keyboard.press('ControlOrMeta+Shift+g');
    await expect.poll(() => lanes(page)).toBe('One Two Three');
    await page.waitForTimeout(500);
    expect(await cables(page)).toEqual(wet);
    expect(await loudness(page)).toBeGreaterThan(0.005);
});

test('tracks with effects of their own sound as before in a group, and undo gives the same cables', async ({ page }) => {
    await newFromExample(page, 'Lofi');
    await expect(page.locator('[data-canvas-node-root="breath"]')).toBeVisible({ timeout: 30_000 });
    await expect(heads(page)).toHaveCount(3);
    const wires = () => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.agentTool('look', { what: 'patch' }).then(({ text }) => text.split('\n').filter((line) => / -> (warm|room|out)\./.test(line)).sort()));
    const before = await wires();
    expect(before).toHaveLength(6);
    await lanesStill(page);
    await head(page, 'Piano').click({ position: { x: 90, y: 14 } });
    await head(page, 'Bass').click({ position: { x: 90, y: 14 }, modifiers: ['Shift'] });
    await page.keyboard.press('ControlOrMeta+g');
    await expect(heads(page)).toHaveCount(4);
    // The piano alone goes through its filter and its room.
    await page.waitForTimeout(300);
    expect(await wires()).toEqual(before);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(heads(page)).toHaveCount(3);
    await page.waitForTimeout(300);
    expect(await wires()).toEqual(before);
});

test('a cable of a track in a group that is pulled and drawn again leads through the group, once', async ({ page }) => {
    await carry(page, 'Two', 'One', 0.5, 600);
    await expect.poll(() => lanes(page)).toBe('One + Two* One<One + Two Two<One + Two Three');
    const edit = (lines: string) => page.evaluate((said) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: said }).then(({ ok }) => ok), lines);
    const all = ['b > out', 'c > out', 'synth > out'];
    /** The inputs the sound of the second track goes into. */
    const wires = () => page.evaluate(() => [...(window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch.wires].flatMap(([to, from]) => (from === 'two-gain.audio' ? [to] : [])));
    await expect.poll(() => cables(page)).toEqual(all);
    for (const name of ['One \\+ Two', 'Three']) {
        await head(page, name).hover();
        await head(page, name).getByRole('button', { name: /^Mute/ }).click();
    }
    /** With the group and the third track silent, a sound that is heard goes past the group. */
    const soundless = async () => {
        await page.locator('.oj-transport__play').click();
        await page.waitForTimeout(1200);
        expect(await loudness(page)).toBeLessThan(0.0005);
        await page.locator('.oj-transport__play').click();
    };

    expect(await edit('unwire b.audio -> out.audio')).toBe(true);
    await expect.poll(() => cables(page)).toEqual(['c > out', 'synth > out']);
    expect(await edit('wire b.audio -> out.audio')).toBe(true);
    await expect.poll(() => cables(page)).toEqual(all);
    expect(await wires()).toEqual([expect.stringMatching(/^mix/)]);
    await soundless();

    // An effect put in by cables is heard through the group too.
    expect(await edit('node echo audio.delay\nwire b.audio -> echo.audio\nwire echo.audio -> out.audio\nunwire b.audio -> out.audio')).toBe(true);
    await expect.poll(() => cables(page)).toEqual(['b > echo', 'c > out', 'echo > out', 'synth > out']);
    await soundless();
});
