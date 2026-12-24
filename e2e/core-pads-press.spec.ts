import type { Locator, Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim } from './helpers/midi';
import { askEngine, loudness, settleField, showArrangement } from './journeys/coreSupport';

/** A controller's pads and buttons press what is on the screen: its own transport, and any button held as a pad is hit. */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** A page with a MiniLab that was there before it, and hands on both. */
async function minilab(page: Page) {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="out"]')).toBeVisible({ timeout: 30_000 });
    const send = (...bytes: number[]) => page.evaluate((message) => (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi.send(message), bytes);
    const button = async (cc: number) => { await send(0xb0, cc, 127); await send(0xb0, cc, 0); };
    const pad = async (key: number) => { await send(0x99, key, 90); await send(0x89, key, 0); };
    /** Hold something on the screen while a pad is hit. */
    const hold = async (target: Locator, key: number, ms = 150) => {
        await target.hover();
        await page.mouse.down();
        await page.waitForTimeout(ms);
        await pad(key);
        await page.waitForTimeout(150);
        await page.mouse.up();
    };
    // The first touch brings it.
    await button(74);
    await expect(page.getByRole('group', { name: 'Arturia MiniLab 3' })).toBeVisible();
    const transport = page.getByRole('group', { name: 'Transport' });
    return { send, button, pad, hold, transport, play: transport.getByRole('button', { name: 'Play', exact: true }), stop: transport.getByRole('button', { name: /^(Stop|Pause)$/ }) };
}

test('the MiniLab plays and stops the song, and a pad presses the button it was hit under', async ({ page }) => {
    const { button, pad, hold, play, stop } = await minilab(page);

    // Its Play and Stop are the song's. Play never stops it.
    await button(107);
    await expect(stop).toBeVisible();
    await button(107);
    await page.waitForTimeout(300);
    await expect(stop).toBeVisible();
    await button(106);
    await expect(play).toBeVisible();

    // Held while pad 3 is hit, Play is the pad's: to let go of it plays nothing.
    await hold(play, 38);
    await page.waitForTimeout(300);
    await expect(play).toBeVisible();
    await page.mouse.move(5, 5);
    await play.hover();
    await expect(page.getByRole('tooltip', { includeHidden: true })).toContainText('Pad 3');
    await page.screenshot({ path: test.info().outputPath('play-pad.png') });
    await pad(38);
    await expect(stop).toBeVisible();
    await button(106);
    await expect(play).toBeVisible();

    // A mute goes on and off with each hit.
    const speaker = page.locator('[data-canvas-node-root="out"]');
    await hold(speaker.getByRole('button', { name: 'Mute speaker' }), 39);
    await expect(speaker.getByRole('button', { name: 'Mute speaker' })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('mute-pad.png') });
    await pad(39);
    await expect(speaker.getByRole('button', { name: 'Unmute speaker' })).toBeVisible();
    await pad(39);
    await expect(speaker.getByRole('button', { name: 'Mute speaker' })).toBeVisible();

    // Hit under it once more, the pad lets go of it, and an undo gives it back.
    await hold(speaker.getByRole('button', { name: 'Mute speaker' }), 39);
    const wired = () => page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch.wires.get('out.mute'));
    await expect.poll(wired).toBeUndefined();
    await expect(speaker.getByRole('button', { name: 'Mute speaker' })).toBeVisible();
    await page.keyboard.press('Control+z');
    await expect.poll(wired).toBe('keys.p4');

    // One undo takes the pad off the mute, one more off Play.
    const does = () => page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('keys')?.sets.get('does'));
    await page.keyboard.press('Control+z');
    await pad(39);
    await page.keyboard.press('Control+z');
    await expect.poll(does).toContain('play=107');
    await pad(38);
    await page.waitForTimeout(300);
    await expect(speaker.getByRole('button', { name: 'Mute speaker' })).toBeVisible();
    await expect(play).toBeVisible();
});

test('pads close the loop of a beat, start the metronome and tap the tempo', async ({ page }) => {
    const { send, pad, hold, transport, stop } = await minilab(page);
    const loop = transport.getByRole('button', { name: 'Loop', exact: true });
    const click = transport.getByRole('button', { name: /^Metronome/ });
    const tempo = transport.getByRole('button', { name: /^Tempo/ });
    /** Four beats on a key, 500 ms apart, and the pad where the fifth would be. */
    const beat = async () => page.evaluate(async () => {
        const midi = (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi;
        const from = performance.now();
        for (let i = 0; i < 4; i++) {
            while (performance.now() < from + i * 500) await new Promise((done) => setTimeout(done, 2));
            midi.send([0x90, 60, 100]);
            setTimeout(() => midi.send([0x80, 60, 0]), 150);
        }
        while (performance.now() < from + 2000) await new Promise((done) => setTimeout(done, 2));
        midi.send([0x99, 43, 100]);
        midi.send([0x89, 43, 0]);
    });

    // Loop is there once something was played; held while pad 8 is hit it loops nothing yet.
    await send(0x90, 60, 100);
    await send(0x80, 60, 0);
    await hold(loop, 43);
    await expect(stop).toBeHidden();
    await page.waitForTimeout(3200);
    await beat();
    await expect(stop).toBeVisible();
    await expect(loop).toHaveAttribute('aria-pressed', 'true');
    await expect(tempo).toHaveText('120');

    // Held for a pad, the metronome itself does nothing.
    await hold(click, 42);
    await expect(click).toHaveAttribute('aria-pressed', 'false');
    await pad(42);
    await expect(click).toHaveAttribute('aria-pressed', 'true');

    // The number is no field to type in after its pad was hit, and the pad taps it.
    await hold(tempo, 41);
    await expect(tempo).toBeVisible();
    await page.evaluate(async () => {
        const midi = (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi;
        const from = performance.now();
        for (let i = 0; i < 6; i++) {
            while (performance.now() < from + i * 600) await new Promise((done) => setTimeout(done, 2));
            midi.send([0x99, 41, 100]);
            midi.send([0x89, 41, 0]);
        }
    });
    await expect(tempo).toHaveText(/^(99|100|101)$/);
    await page.screenshot({ path: test.info().outputPath('loop-pad.png') });
});

test('a pad goes to the part of the song whose name was held as it was hit', async ({ page }) => {
    const { button, pad, hold, stop } = await minilab(page);
    const edit = (lines: string) => page.evaluate((text) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }> } }).__openjammerE2E.agentTool('edit', { lines: text }), lines);
    expect(await edit('track riff -> synth\nnotes riff 1 x8 C3 E3 G3 E3\nsection 1 4 Verse\nsection 5 8 Last Chorus')).toMatchObject({ ok: true });
    await showArrangement(page);
    await settleField(page);
    const transport = async () => (await askEngine(page, 'transport')).join('\n');

    await button(107);
    await expect(stop).toBeVisible();
    // Held for a pad, the name itself goes nowhere.
    const chorus = page.getByRole('button', { name: 'Last Chorus', exact: true });
    await hold(chorus, 38);
    await page.waitForTimeout(300);
    expect(await transport()).not.toContain('goes=');
    await pad(38);
    await expect.poll(transport).toContain('goes=16@');
    await expect(chorus.locator('.arrangement-comes-next')).toHaveCount(1);
    await pad(38);
    await expect.poll(transport).not.toContain('goes=');

    // The pad says where it goes, by the name of the part.
    await page.getByRole('group', { name: 'Arturia MiniLab 3' }).getByRole('button', { name: 'Pad 3', exact: true }).hover();
    await expect(page.getByRole('tooltip', { includeHidden: true })).toContainText('Pad 3: Last Chorus');
});

test('a pad hit under the arrow of an instrument goes to its next sound, and the keys play that one', async ({ page }) => {
    const { send, pad, hold } = await minilab(page);
    const synth = page.locator('[data-canvas-node-root="synth"]');
    const plays = () => page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { kind: string }> } } } }).__ojCore.session.patch.nodes.get('synth')?.kind);
    const first = await plays();
    await hold(synth.getByRole('button', { name: /instead$/ }).last(), 40);
    // Held for a pad, it is not pressed itself.
    expect(await plays()).toBe(first);
    await pad(40);
    await expect.poll(plays).not.toBe(first);
    const second = await plays();
    await pad(40);
    await expect.poll(plays).not.toBe(second);
    await send(0x90, 60, 100);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    await send(0x80, 60, 0);
});
