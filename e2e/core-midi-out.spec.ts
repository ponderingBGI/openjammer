import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, needsPageCore, touchPage } from './journeys/coreSupport';

/** A synthesizer that is plugged in, played from the canvas and from the song (`midi.out`). */

needsPageCore();

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean; reasons?: string[] }> } } };
type Sent = { port: string; bytes: number[]; time: number; now: number };
const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const sent = (page: Page) => page.evaluate(() => (window as unknown as { __sent: Sent[] }).__sent);

/** A browser whose MIDI was allowed before, with the outputs of a synthesizer and of what is no machine. */
async function plugIn(page: Page): Promise<void> {
    await page.addInitScript(() => {
        const all: Sent[] = [];
        const outputs = new Map<string, unknown>();
        const access = { inputs: new Map(), outputs, onstatechange: null as null | (() => void) };
        Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
        const query = navigator.permissions.query.bind(navigator.permissions);
        navigator.permissions.query = async (asked) => ((asked.name as string) === 'midi' ? { state: 'granted' } as PermissionStatus : query(asked));
        const plug = (...names: string[]) => {
            outputs.clear();
            for (const name of names) outputs.set(name, { name, state: 'connected', send: (bytes: Uint8Array, time: number) => all.push({ port: name, bytes: [...bytes], time, now: performance.now() }) });
            access.onstatechange?.();
        };
        plug('Midi Through Port-0', 'Minilogue xd MIDI 2');
        Object.assign(window, { __sent: all, __plug: plug });
    });
}

test('a synthesizer is played by the keyboard as soon as its card is there, and by a pattern in time', async ({ page }) => {
    await plugIn(page);
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    await touchPage(page);

    await page.keyboard.press('Control+k');
    await page.keyboard.type('hardware synth');
    await page.keyboard.press('Enter');
    const card = page.locator('[data-core-live-panel="midi.out"]');
    await expect(card).toBeVisible();
    await expect(card).toContainText('Minilogue xd');
    // The card and its track are called by its name.
    await expect(page.getByText('Minilogue xd', { exact: true })).toHaveCount(3);
    const patch = await askEngine(page, 'patch');
    const id = patch.map((line) => /node (\S+) midi\.out/.exec(line)?.[1]).find(Boolean)!;
    expect(patch.join('\n')).toMatch(new RegExp(`wire \\S+ -> ${id}\\.notes`));
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

    // Four steps a beat of 0.5 s, each on its place.
    const edited = await page.evaluate((id) => (window as unknown as Core).__ojCore.session.edit([
        'node clock ctl.transport bpm=120 autoplay=1', 'node steps note.steps s1=36 s2=38 s3=40 s4=41 length=4 beats=0.25', `set ${id}.channel 2`, `unwire ${id}.notes`, `wire steps.notes -> ${id}.notes`,
    ]).then(({ ok, reasons }) => reasons?.join() || ok), id);
    expect(edited).toBe(true);
    await expect.poll(async () => (await sent(page)).filter(({ bytes }) => bytes[0] === 0x91).length, { timeout: 15_000 }).toBeGreaterThan(12);
    const hits = (await sent(page)).filter(({ bytes }) => bytes[0] === 0x91).slice(2, 12);
    expect(new Set(hits.map(({ port }) => port))).toEqual(new Set(['Minilogue xd MIDI 2']));
    for (let n = 1; n < hits.length; n++) expect(Math.abs(hits[n]!.time - hits[n - 1]!.time - 125)).toBeLessThan(6);

    // Pulled out it stays chosen; plugged in again it plays on.
    const plug = (...names: string[]) => page.evaluate((names) => (window as unknown as { __plug: (...names: string[]) => void }).__plug(...names), names);
    await plug();
    await expect(card).toContainText('Unplugged');
    await plug('Minilogue xd MIDI 2');
    await expect(card).not.toContainText('Unplugged');
    const before = (await sent(page)).length;
    await expect.poll(async () => (await sent(page)).length).toBeGreaterThan(before + 4);

    // Its card goes: nothing hangs.
    await page.evaluate((id) => (window as unknown as Core).__ojCore.session.edit([`del ${id}`]), id);
    await page.waitForTimeout(300);
    const down = new Set<number>();
    for (const { bytes } of await sent(page)) {
        if (bytes[0] === 0x91) down.add(bytes[1]!);
        if (bytes[0] === 0x81) down.delete(bytes[1]!);
    }
    expect([...down]).toEqual([]);
});
