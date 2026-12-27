import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openTestPatch } from './helpers/newFromExample';
import { openCard } from './helpers/openCard';
import { touchPage } from './journeys/coreSupport';
import { keyboardOn } from './helpers/keyboardOn';

/**
 * Groups in a page with no engine on the computer (`?core=web`): two nodes
 * made one, gone into, changed inside and heard, left, and all of it there
 * after a reload; then undone, the group going from under the person inside
 * it. The steps with every port and lead are `webGroups.integration.test.ts`.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);

/** How loud the engine's node plays now: the loudest of a few blocks, read off an analyser beside it. */
const loudness = (page: Page) =>
    page.evaluate(async () => {
        const web = (window as unknown as { __ojWebCore: { context: AudioContext; node: AudioWorkletNode; analyser?: AnalyserNode } }).__ojWebCore;
        if (!web.analyser) {
            web.analyser = web.context.createAnalyser();
            web.node.connect(web.analyser);
        }
        const samples = new Float32Array(web.analyser.fftSize);
        let most = 0;
        for (let i = 0; i < 5; i++) {
            await new Promise((resolve) => setTimeout(resolve, 60));
            web.analyser.getFloatTimeDomainData(samples);
            for (const sample of samples) most = Math.max(most, Math.abs(sample));
        }
        return most;
    });

type Read = { lines: Array<{ head: string; rest: string }> };

const asked = (page: Page, line: string) =>
    page.evaluate(
        (request) =>
            (window as unknown as { __ojCore: { session: { request(line: string): Promise<Read> } } }).__ojCore.session.request(request).then((answer) => answer.lines.map((line) => line.rest)),
        line,
    );
/** What the engine holds inside a group's kind, a line each, and at the top. */
const inside = (page: Page, kind: string) => asked(page, `inside ${kind}`);
const patch = (page: Page) => asked(page, 'patch');

/** Every edit is answered and on disk, and none was refused. */
const saved = async (page: Page) =>
    expect(await page.evaluate(() => (window as unknown as { __ojWebCore: { saved(): Promise<unknown> } }).__ojWebCore.saved())).toEqual({ refused: [], written: true });

const header = (page: Page, id: string) => node(page, id).locator('.oj-node__title').first();

/** Every node of the example, as it is before anything is grouped. */
const WOBBLE = ['lfo', 'sweep', 'osc', 'lp', 'out'];

/** The page opened on a project of the example that plays by itself. */
async function openWobble(page: Page) {
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await openTestPatch(page, 'wobble');
    for (const id of WOBBLE) await expect(node(page, id)).toBeVisible({ timeout: 30_000 });
}

/** The group as the engine holds it, with what its knobs are at. */
const outside = async (page: Page) => (await patch(page)).find((line) => line.startsWith('node group ')) ?? '';

/** A group is named as it is made: until that is done the keys write its name. */
async function leaveName(page: Page) {
    await expect(page.getByRole('textbox', { name: 'Name' })).toBeFocused();
    await page.keyboard.press('Enter');
}

/** Two nodes made a group, from the ring on them: the saw and the filter, unless others are named. */
async function groupTwo(page: Page, one = 'osc', other = 'lp') {
    await header(page, one).click();
    await header(page, other).click({ modifiers: ['Shift'] });
    await header(page, other).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Group' }).click();
    await leaveName(page);
}

test('two nodes are made a group, gone into, changed inside, left, kept across a reload, and undone', async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openWobble(page);
    await touchPage(page);
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);

    // Grouped from the menu on the two: one card in their place, and it still plays.
    await groupTwo(page);
    await expect(node(page, 'group')).toBeVisible();
    await expect(node(page, 'osc')).toHaveCount(0);
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await page.screenshot({ path: testInfo.outputPath('grouped.png') });

    // Inside: the two as they were, between the group's inputs and outputs. The saw all the way down is heard.
    await header(page, 'group').click();
    await page.keyboard.press('e');
    await expect(node(page, 'group/osc')).toBeVisible();
    await expect(node(page, 'group/lp')).toBeVisible();
    await expect(node(page, 'out')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('inside.png') });
    await openCard(page, 'group/osc');
    const level = node(page, 'group/osc').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('Home');
    // It is on the group's front too, so it is turned there.
    await expect.poll(() => outside(page)).toContain('osc=0');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);

    // Out again, and a reload: the group, and what was changed in it, are there.
    await level.blur();
    await page.keyboard.press('q');
    await expect(node(page, 'out')).toBeVisible();
    await expect(node(page, 'group/osc')).toHaveCount(0);
    const [held, front] = [await inside(page, 'group.1'), await outside(page)];
    await saved(page);
    await page.reload();
    await expect(node(page, 'group')).toBeVisible({ timeout: 30_000 });
    expect(await inside(page, 'group.1')).toEqual(held);
    expect(await outside(page)).toBe(front);

    // The group that came back is changed like any other, and undo takes the change back from inside it.
    await header(page, 'group').click();
    await page.keyboard.press('e');
    await level.focus();
    await level.press('End');
    await expect.poll(() => outside(page)).toContain('osc=1');
    await level.blur();
    await page.keyboard.press('Control+z');
    await expect.poll(() => outside(page)).toBe(front);
    expect(errors).toEqual([]);
});

test('what comes out of a group is in the hand the moment it is seen', async ({ page }) => {
    await openWobble(page);
    await groupTwo(page);
    await expect(header(page, 'group')).toBeVisible();
    await page.evaluate(() => {
        const there = (id: string) => document.querySelector(`[data-canvas-node-root="${id}"]`);
        const watch = new MutationObserver(() => {
            if (!there('osc') || !there('lp')) return;
            watch.disconnect();
            document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', code: 'Delete', bubbles: true, cancelable: true }));
        });
        watch.observe(document.body, { subtree: true, childList: true });
    });
    await page.keyboard.press('Control+Shift+g');
    await expect(node(page, 'group')).toHaveCount(0);
    for (const id of ['osc', 'lp']) await expect(node(page, id)).toHaveCount(0);
    await page.keyboard.press('Control+z');
    for (const id of ['osc', 'lp']) await expect(node(page, id)).toBeVisible();
});

test('Ctrl+G makes the chosen cards one, and Ctrl+Shift+G its cards again', async ({ page }) => {
    await openWobble(page);
    await header(page, 'osc').click();
    await header(page, 'lp').click({ modifiers: ['Shift'] });
    await page.keyboard.press('Control+g');
    await expect(node(page, 'group')).toBeVisible();
    await leaveName(page);
    for (const id of ['osc', 'lp']) await expect(node(page, id)).toHaveCount(0);
    await page.keyboard.press('Control+Shift+g');
    await expect(node(page, 'group')).toHaveCount(0);
    for (const id of WOBBLE) await expect(node(page, id)).toBeVisible();
    // What comes is in the hand, by undo and redo too: the same keys go on with it.
    // It is another group than the one before, which can still come back.
    await page.keyboard.press('Control+g');
    await expect(node(page, 'group2')).toBeVisible();
    await leaveName(page);
    await page.keyboard.press('Control+z');
    await expect(node(page, 'osc')).toBeVisible();
    await page.keyboard.press('Control+Shift+z');
    await expect(node(page, 'group2')).toBeVisible();
    await page.keyboard.press('Control+Shift+g');
    await expect(node(page, 'group2')).toHaveCount(0);
    await page.keyboard.press('Delete');
    for (const id of ['osc', 'lp']) await expect(node(page, id)).toHaveCount(0);
    await page.keyboard.press('Control+z');
    for (const id of ['osc', 'lp']) await expect(node(page, id)).toBeVisible();
    await page.keyboard.press('Delete');
    for (const id of ['osc', 'lp']) await expect(node(page, id)).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await saved(page);
});

test('undoing the group from inside it brings its nodes back and the person out', async ({ page }) => {
    await openWobble(page);
    await groupTwo(page);
    await header(page, 'group').click();
    await page.keyboard.press('e');
    await expect(node(page, 'group/osc')).toBeVisible();
    await page.keyboard.press('Control+z');
    for (const id of WOBBLE) await expect(node(page, id)).toBeVisible();
    await expect(node(page, 'group')).toHaveCount(0);
    await saved(page);
    await page.reload();
    await expect(node(page, 'osc')).toBeVisible({ timeout: 30_000 });
    await expect(node(page, 'group')).toHaveCount(0);
});

test('the keys and the synth of a new project play on as a group, from outside and inside it, and the group is called Synth', async ({ page }, testInfo) => {
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await keyboardOn(page);
    await groupTwo(page, 'keys', 'synth');
    await expect(header(page, 'group')).toContainText('Synth');

    // The keyboard that was on is on still: its number went into the group with it.
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);

    // In by its window, as E is a note now: this one is held all the way, and lit on the keys inside.
    await node(page, 'group').locator('.porthole').click();
    const c3 = node(page, 'group/keys').locator('[data-core-key="48"]');
    await expect(c3).toHaveAttribute('aria-pressed', 'true');
    expect(await loudness(page)).toBeGreaterThan(0.01);
    await page.screenshot({ path: testInfo.outputPath('inside-playing.png') });
    await page.keyboard.up('KeyZ');
    await expect(c3).toHaveAttribute('aria-pressed', 'false');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);

    // Switched off, Q is the way out again and E the way in, and neither is heard.
    await page.keyboard.press('Escape');
    await page.keyboard.press('q');
    await expect(node(page, 'out')).toBeVisible();
    await header(page, 'group').click();
    await page.keyboard.press('e');
    await expect(node(page, 'group/keys')).toBeVisible();
    expect(await loudness(page)).toBeLessThan(0.001);
    await page.keyboard.press('q');
    await expect(node(page, 'out')).toBeVisible();

    // A keyboard that comes beside the group takes the next number, and the one inside keeps its own.
    const session = (line: string) => page.evaluate((said) => (window as unknown as { __ojCore: { session: { request(line: string): Promise<unknown> } } }).__ojCore.session.request(said), line);
    await session('node other keys.in');
    await session('layout node other place x=0 y=600 key=3');
    await expect(node(page, 'other').locator('[data-core-keys-on]')).toHaveText('3');
    await page.keyboard.press('2');
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await page.keyboard.up('KeyZ');
    await page.keyboard.press('Escape');
    await session('del other');
    await expect(node(page, 'other')).toHaveCount(0);

    // So it does after a reload, before anyone has looked inside.
    await saved(page);
    await page.reload();
    await expect(header(page, 'group')).toContainText('Synth', { timeout: 30_000 });
    await page.keyboard.press('2');
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
});

test('a number brought to the outside of a group is a dial on its card, turned by hand and by a cable', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const edit = (...lines: string[]) =>
        page.evaluate((text) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('edit', { lines: text }), lines.join('\n'));
    expect(await edit('node lp audio.lowpass cutoff=900', 'wire synth.audio -> lp.audio', 'wire lp.audio -> out.audio', 'group warm synth lp')).toMatchObject({ ok: true });
    const dials = node(page, 'warm').getByRole('slider');
    await expect(node(page, 'warm')).toContainText('Synth');
    // The bend and the pedal of the keys go in there too, and are no dials.
    await expect(dials).toHaveCount(0);
    expect(await edit('wire warm/:inputs.dark -> warm/lp.cutoff')).toMatchObject({ ok: true });
    await expect(dials).toHaveCount(1);
    await expect(dials).toHaveAttribute('aria-valuenow', '900');
    await dials.focus();
    await page.keyboard.press('ArrowUp');
    await expect(dials).not.toHaveAttribute('aria-valuenow', '900');
    await saved(page);
    expect(await edit('node sweep ctl.cycle beats=1 low=300 high=2000', 'wire sweep.value -> warm.dark')).toMatchObject({ ok: true });
    await expect(node(page, 'warm').locator('[data-port-id="dark"]')).toHaveCount(1);
    const now = () => dials.getAttribute('aria-valuenow');
    const was = await now();
    await expect.poll(now).not.toBe(was);
});
