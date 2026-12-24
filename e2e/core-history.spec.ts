/**
 * The steps of a project in a real browser (`docs/history.md`): something
 * deleted long ago comes back without anything else, an earlier value is
 * changed with the later steps applied again, and all of it is there after a
 * reload.
 */

import { expect, test, type Page } from '@playwright/test';

interface Session {
    patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }>; wires: Map<string, string> };
    request(line: string): Promise<{ lines: Array<{ head: string; rest: string }> }>;
}
interface Hooks { __ojCore: { session: Session; applyEdit(build: () => string[], label: string): Promise<{ ok: boolean }> }; __ojWebCore: { saved(): Promise<unknown> } }

const opened = (page: Page) => expect.poll(() => page.evaluate(() => (window as unknown as Partial<Hooks>).__ojCore?.session.patch.nodes.size ?? 0), { timeout: 30_000 }).toBeGreaterThan(2);
const edit = (page: Page, ...lines: string[]) => page.evaluate((lines) => (window as unknown as Hooks).__ojCore.applyEdit(() => lines, 'Edit patch'), lines).then((said) => expect(said.ok).toBe(true));
const value = (page: Page, id: string, port: string) => page.evaluate(([id, port]) => (window as unknown as Hooks).__ojCore.session.patch.nodes.get(id!)?.sets.get(port!) ?? null, [id, port]);
const has = (page: Page, id: string) => page.evaluate((id) => (window as unknown as Hooks).__ojCore.session.patch.nodes.has(id), id);
const steps = (page: Page) => page.locator('.oj-steps__step');

test('a card deleted long ago comes back from its step, and nothing else changes', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    await edit(page, 'node verb audio.reverb mix=0.3', 'layout node verb place x=60 y=420');
    await edit(page, 'node lp audio.lowpass cutoff=500', 'wire verb.audio -> lp.audio', 'layout node lp place x=360 y=420');
    await edit(page, 'del verb', 'layout del verb');
    await edit(page, 'set lp.cutoff 900');

    await page.keyboard.press('h');
    await expect(page.getByRole('region', { name: 'History' })).toBeVisible();
    await page.getByRole('button', { name: /^Delete / }).click();
    const moment = page.getByTestId('moment');
    await expect(moment).toBeVisible();
    // What was deleted is seen where it was, in ink, and a press brings it.
    await moment.getByRole('button', { name: /^Bring back Verb/ }).click();
    await expect.poll(() => has(page, 'verb')).toBe(true);
    expect(await value(page, 'verb', 'mix')).toBe('0.3');
    expect(await value(page, 'lp', 'cutoff')).toBe('900');
    expect(await page.evaluate(() => (window as unknown as Hooks).__ojCore.session.patch.wires.get('lp.audio'))).toBe('verb.audio');
    // It is a step like any other, at the end.
    await expect(steps(page).last()).toHaveAccessibleName('Bring back Verb');
    await page.keyboard.press('Escape');
    await expect(moment).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('region', { name: 'History' })).toHaveCount(0);
    expect(errors).toEqual([]);
});

test('an earlier value is changed, there and at its step, and the later steps apply again on top, also after a reload', async ({ page }) => {
    await page.goto('/?core=web');
    await opened(page);
    await edit(page, 'node lp audio.lowpass cutoff=500', 'layout node lp place x=60 y=420');
    await edit(page, 'set lp.cutoff 700');
    await edit(page, 'node verb audio.reverb mix=0.3', 'wire lp.audio -> verb.audio', 'layout node verb place x=360 y=420');

    await page.getByRole('button', { name: 'History' }).click();
    // Go back to the change of the cutoff: the reverb is not there yet.
    await page.getByRole('button', { name: /^Change .*cutoff/ }).click();
    await page.getByRole('button', { name: 'Go here' }).click();
    await expect.poll(() => has(page, 'verb')).toBe(false);
    await edit(page, 'set lp.cutoff 1200');
    await page.getByRole('button', { name: 'Back to now' }).click();
    await expect.poll(() => has(page, 'verb')).toBe(true);
    expect(await value(page, 'lp', 'cutoff')).toBe('1200');

    // At the step itself, with its dial: the reverb stays all the while.
    await steps(page).and(page.getByRole('button', { name: /^Change .*cutoff/ })).last().click();
    const dial = page.getByTestId('moment').getByRole('slider');
    await dial.focus();
    await dial.press('End');
    await expect.poll(async () => Number(await value(page, 'lp', 'cutoff'))).toBeGreaterThan(5000);
    expect(await has(page, 'verb')).toBe(true);
    const all = await steps(page).count();

    await page.evaluate(() => (window as unknown as Hooks).__ojWebCore.saved());
    await page.reload();
    await opened(page);
    await page.getByRole('button', { name: 'History' }).click();
    await expect(steps(page)).toHaveCount(all);
    // Drawn to the start, the mark takes the project there.
    const mark = page.getByRole('button', { name: 'Where the project stands' });
    const [from, to] = [(await mark.boundingBox())!, (await steps(page).first().boundingBox())!];
    await page.mouse.move(from.x + from.width / 2, from.y + 6);
    await page.mouse.down();
    await page.mouse.move(to.x + to.width, from.y + 6, { steps: 8 });
    await page.mouse.up();
    await expect.poll(() => has(page, 'lp')).toBe(false);
    await page.getByRole('button', { name: 'Back to now' }).click();
    await expect.poll(() => has(page, 'verb')).toBe(true);
});
