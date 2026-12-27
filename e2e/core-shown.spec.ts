import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { bootCore, needsPageCore } from './journeys/coreSupport';

/**
 * Explain mode: a hand plays what can be done with the thing under the pointer
 * (`src/components/Show`). Each test points at a thing, reads where that hand
 * presses and lets go, does the same with the mouse, and sees it happen.
 */

needsPageCore();
test.use({ viewport: { width: 1440, height: 1000 } });

type Core = { __ojCore: { session: { layout: { nodes: Map<string, { sets: Map<string, string> }> }; patch: { nodes: Map<string, { sets: Map<string, string> }>; wires: Map<string, string> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };

const wires = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([to, from]) => `${from} -> ${to}`));
const sets = (page: Page, node: string) => page.evaluate((id) => JSON.stringify([...(window as unknown as Core).__ojCore.session.patch.nodes.get(id)!.sets]), node);
const middle = async (page: Page, selector: string, along = 0.5, down = 0.5) => {
    const box = (await page.locator(selector).first().boundingBox())!;
    return { x: Math.round(box.x + box.width * along), y: Math.round(box.y + box.height * down) };
};

async function explaining(page: Page, song = false): Promise<void> {
    await bootCore(page, { project: 'example' });
    if (song) {
        await page.evaluate(() => (window as unknown as { __openjammerE2E: { setFixture(name: string): void } }).__openjammerE2E.setFixture('paperSketch'));
        await expect(page.locator('.arrangement-clip')).toHaveCount(3);
    }
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('openjammer:toggle-help')));
    await expect(page.locator('.oj-help')).toBeVisible();
}

/** Point there, wait until the hand does this, and do as it does. */
async function doAsShown(page: Page, at: { x: number; y: number }, says: string): Promise<void> {
    // From nowhere: a thing that was just used shows nothing until the pointer comes back to it.
    await page.mouse.move(1, 1);
    await page.mouse.move(at.x, at.y);
    const play = page.locator(`.oj-shown__play[data-shown="${says}"]`);
    await expect(play).toBeAttached({ timeout: 9_000 });
    const [from, to, press, key] = await play.evaluate((element) => {
        const { at, to, press } = (element as HTMLElement).dataset;
        const point = (text?: string) => text?.split(' ').map(Number);
        return [point(at), point(to), press, element.querySelector('kbd')?.textContent] as const;
    });
    if (key) return page.keyboard.press(key);
    const [x, y] = from!;
    if (press === 'twice') return page.mouse.dblclick(x!, y!);
    await page.mouse.move(x!, y!);
    await page.mouse.down();
    // The other hand has stepped back.
    await expect(page.locator('.oj-shown')).toHaveCount(0);
    if (press === 'long') await page.waitForTimeout(450);
    if (press === 'shake') for (const aside of [34, -34, 34, -34]) await page.mouse.move(x! + aside, y!, { steps: 4 });
    if (to) await page.mouse.move(to[0]!, to[1]!, { steps: 8 });
    await page.mouse.up();
}

test('a cable is pulled, and pulled out, as the hand shows it', async ({ page }) => {
    await explaining(page);
    const cable = 'synth.audio -> out.audio';
    expect(await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(['unwire out.audio']).then(({ ok }) => ok))).toBe(true);
    await expect.poll(() => wires(page)).not.toContain(cable);
    await doAsShown(page, await middle(page, '[data-node-id="synth"][data-port-id="audio"]'), 'shownWire');
    await expect.poll(() => wires(page)).toContain(cable);

    const [from, to] = [await middle(page, '[data-node-id="synth"][data-port-id="audio"]'), await middle(page, '[data-node-id="out"][data-port-id="audio"]')];
    const x = Math.round((from.x + to.x) / 2);
    const top = () => page.evaluate(([x, y]) => {
        for (let down = -10; down < 60; down++) if (document.elementFromPoint(x!, y! + down)?.closest('[data-cable]')) return y! + down;
        return -1;
    }, [x, from.y]);
    // It swings a little until it hangs: seen in one place four times.
    const seen: number[] = [];
    await expect.poll(async () => { seen.push(await top()); return seen.length > 3 && new Set(seen.slice(-4)).size === 1; }, { intervals: [200] }).toBe(true);
    await doAsShown(page, { x, y: seen.at(-1)! + 6 }, 'shownOut');
    await expect.poll(() => wires(page)).not.toContain(cable);
});

test('a dial and a picture turn as the hand shows it', async ({ page }) => {
    await explaining(page);
    const dial = page.locator('[data-canvas-node-root="out"] .oj-knob');
    const level = await dial.getAttribute('aria-valuenow');
    await doAsShown(page, await middle(page, '[data-canvas-node-root="out"] .oj-knob'), 'shownTurn');
    await expect.poll(() => dial.getAttribute('aria-valuenow')).not.toBe(level);
    const sound = await sets(page, 'synth');
    await doAsShown(page, await middle(page, '[data-canvas-node-root="synth"] .sound-picture'), 'shownTurn');
    await expect.poll(() => sets(page, 'synth')).not.toBe(sound);
});

test('a card is moved, filled the canvas with, switched on and added as the hand shows it', async ({ page }) => {
    await explaining(page);
    const card = page.locator('[data-canvas-node-root="synth"]');
    const before = (await card.boundingBox())!;
    await doAsShown(page, await middle(page, '[data-canvas-node-root="synth"] .oj-node__header'), 'shownMove');
    await expect.poll(async () => Math.abs((await card.boundingBox())!.x - before.x)).toBeGreaterThan(40);

    await doAsShown(page, await middle(page, '[data-core-key="60"]'), 'shownSwitch');
    await expect(page.locator('[data-core-keys-on][aria-pressed="true"]')).toHaveText('2');
    // On now, it is played, and its number is not shown again.
    await doAsShown(page, await middle(page, '[data-core-key="60"]', 0.5, 0.8), 'shownPlay');
    await page.keyboard.press('Escape');

    const paper = await page.evaluate(() => {
        const dock = document.querySelector('.oj-dock-edge')!.getBoundingClientRect().top;
        for (let y = dock - 90; y > 60; y -= 20) for (let x = 200; x < 1100; x += 40) if (document.elementFromPoint(x, y)?.matches('.node-canvas-content, .node-canvas-stage, .node-canvas-world, .node-canvas')) return { x, y: Math.round(y) };
        return null;
    });
    await doAsShown(page, paper!, 'shownAdd');
    await expect(page.locator('.ask-field')).toBeVisible();
    await page.keyboard.press('Escape');

    const small = (await card.boundingBox())!.width;
    await doAsShown(page, await middle(page, '[data-canvas-node-root="synth"] .oj-node__header'), 'shownInside');
    await expect.poll(async () => (await card.boundingBox())!.width).toBeGreaterThan(small * 1.3);
});

test('the song is moved, opened, played from and pulled apart as the hand shows it', async ({ page }) => {
    await explaining(page, true);
    const clip = page.locator('[data-clip-id="t2.c0"]');
    const left = async () => (await clip.boundingBox())!.x;
    let before = await left();
    await doAsShown(page, await middle(page, '[data-clip-id="t2.c0"]', 0.5, 0.8), 'shownMove');
    await expect.poll(async () => Math.abs((await left()) - before)).toBeGreaterThan(20);

    const position = page.locator('.oj-transport__position').first();
    const [ruler, at] = [await middle(page, '.arrangement-ruler-viewport', 0.05, 0.8), await position.textContent()];
    await doAsShown(page, ruler, 'shownJump');
    await expect.poll(() => position.textContent()).not.toBe(at);

    before = await left();
    await doAsShown(page, { x: ruler.x + 40, y: ruler.y }, 'shownRoom');
    await expect.poll(left).toBeGreaterThan(before + 20);

    const fader = page.locator('.arrangement-track__volume').first();
    const level = await fader.inputValue();
    await doAsShown(page, await middle(page, '.arrangement-track__title'), 'shownLevel');
    await expect.poll(() => fader.inputValue()).not.toBe(level);

    const line = page.locator('[data-clip-id="t2.c0"] .arrangement-clip__level');
    await expect(line).toHaveText('0.0 dB');
    await doAsShown(page, await middle(page, '[data-clip-id="t2.c0"] .arrangement-clip__level'), 'shownLevel');
    await expect(line).toHaveText(/^-/);

    await doAsShown(page, await middle(page, '[data-clip-id="t2.c0"]', 0.5, 0.8), 'shownInside');
    await expect(page.locator('.piano-roll')).toBeVisible();
});

test('the timeline is pulled as the hand shows it, and nothing is shown once explain mode is left', async ({ page }) => {
    await explaining(page);
    const edge = page.locator('.oj-dock-edge');
    const top = async () => (await edge.boundingBox())!.y;
    const before = await top();
    await doAsShown(page, await middle(page, '.oj-dock-edge__grip', 0.3), 'shownDock');
    await expect.poll(async () => Math.abs((await top()) - before)).toBeGreaterThan(40);

    await page.keyboard.press('Shift+?');
    await expect(page.locator('.oj-help')).toHaveCount(0);
    const at = await middle(page, '[data-canvas-node-root="synth"] .oj-node__header');
    await page.mouse.move(at.x, at.y);
    await page.waitForTimeout(700);
    await expect(page.locator('.oj-shown')).toHaveCount(0);
});

test('what a key does is pulled onto another key as the hand shows it, and Ctrl+Z takes it back', async ({ page }) => {
    await explaining(page);
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('region', { name: 'Settings' });
    await settings.getByRole('button', { name: /^Shortcuts/ }).click();
    const own = () => page.evaluate(() => (JSON.parse(localStorage.getItem('openjammer-keybindings') ?? '{}') as { state?: { customBindings: object } }).state?.customBindings ?? {});
    await settings.locator('[data-key="l"]').scrollIntoViewIfNeeded();
    await doAsShown(page, await middle(page, '[data-key="l"]'), 'shownKey');
    await expect.poll(async () => Object.keys(await own())).toEqual(['arrangement.loop']);
    await expect(settings.locator('[data-key="l"]')).toBeDisabled();

    // Onto one that is taken: the two swap.
    await page.locator('.keyboard-picture__key.is-own').hover();
    await page.mouse.down();
    const tap = await middle(page, '[data-key="t"]');
    await page.mouse.move(tap.x, tap.y, { steps: 8 });
    await expect(settings.locator('[data-key="t"]')).toHaveClass(/is-under/);
    await page.mouse.up();
    await expect.poll(async () => Object.keys(await own()).sort()).toEqual(['arrangement.loop', 'transport.tap']);
    expect(await own()).toMatchObject({ 'arrangement.loop': { key: 't' } });

    await page.keyboard.press('Control+z');
    await expect.poll(async () => Object.keys(await own())).toEqual(['arrangement.loop']);
    await settings.getByRole('button', { name: 'Reset shortcuts' }).click();
    await expect.poll(own).toEqual({});
    await page.keyboard.press('Control+z');
    await expect.poll(async () => Object.keys(await own())).toEqual(['arrangement.loop']);
    // All of that was about the keys: the song has nothing to take back.
    await expect(settings.getByRole('alertdialog')).toHaveCount(0);
});

test('the metronome is pulled back as the hand shows it, and its rod swings with the song', async ({ page }) => {
    await explaining(page, true);
    const click = page.getByRole('button', { name: /^Metronome/ });
    await doAsShown(page, await middle(page, '.oj-transport__click'), 'shownCount');
    await expect(click).toHaveAccessibleName('Metronome, 1 bar count-in');
    await expect(click).toHaveAttribute('aria-pressed', 'false');

    await click.click();
    await expect(click).toHaveAttribute('aria-pressed', 'true');
    const rod = () => page.locator('.oj-transport__rod').evaluate((element) => (element as SVGGElement).style.rotate);
    expect(await rod()).toBe('');
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    // Seen on both sides of the middle.
    const sides = new Set<number>();
    await expect.poll(async () => { sides.add(Math.sign(parseFloat(await rod()) || 0)); return sides.has(1) && sides.has(-1); }, { intervals: [70], timeout: 9_000 }).toBe(true);
    await page.getByRole('button', { name: /^(Pause|Stop)/ }).first().click();
    await expect.poll(rod).toBe('');
});

test('an effect is laid on a cable, and shaken out of it, as the hand shows it', async ({ page }) => {
    await explaining(page);
    const cables = async () => (await wires(page)).filter((wire) => wire.includes('.audio')).sort();
    const edit = (lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines).then(({ ok }) => ok), lines);
    const before = await cables();
    const synth = (await page.locator('[data-canvas-node-root="synth"] .oj-node').boundingBox())!;
    expect(await edit(['node verb audio.reverb'])).toBe(true);
    await expect(page.locator('[data-canvas-node-root="verb"] .oj-node')).toBeVisible();
    // Beside the hand's card, and with a cable to be laid on in sight.
    expect(await page.evaluate(([x, y]) => (window as unknown as Core).__ojCore.session.edit([`layout node verb place x=${x} y=${y}`]).then(({ ok }) => ok), [600, 330])).toBe(true);
    // It glides there, and is pointed at once it lies still.
    let was = synth;
    await expect.poll(async () => {
        const now = (await page.locator('[data-canvas-node-root="verb"] .oj-node').boundingBox())!;
        const still = now.x === was.x && now.y === was.y;
        was = now;
        return still && now.y > synth.y + 100;
    }, { intervals: [100] }).toBe(true);
    await doAsShown(page, await middle(page, '[data-canvas-node-root="verb"] .oj-node__header'), 'shownLay');
    await expect.poll(cables).toEqual(['synth.audio -> verb.audio', 'verb.audio -> out.audio']);
    await expect(page.locator('.is-parted')).toHaveCount(0);
    // It glides to where it belongs between the two.
    await expect.poll(() => page.evaluate(() => {
        const aside = (of: (id: string) => number) => of('verb') - of('synth');
        const drawn = aside((id) => document.querySelector(`[data-canvas-node-root="${id}"] .oj-node`)!.getBoundingClientRect().x);
        return Math.abs(drawn - aside((id) => Number((window as unknown as Core).__ojCore.session.layout.nodes.get(id)?.sets.get('x'))));
    })).toBeLessThan(1);
    await doAsShown(page, await middle(page, '[data-canvas-node-root="verb"] .oj-node__header'), 'shownShake');
    await expect.poll(cables).toEqual(before);
});
