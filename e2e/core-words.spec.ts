import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim } from './helpers/midi';
import { askEngine, settleField } from './journeys/coreSupport';

/** The words of a song as large as the screen: they get their times by tapping along once, and follow the song from then on. */

type Bridge = { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean }>; graphSnapshot(): { nodes: { id: string; data: Record<string, unknown> }[] } } };

const edit = (page: Page, lines: string) => page.evaluate((text) => (window as unknown as Bridge).__openjammerE2E.agentTool('edit', { lines: text }), lines);
const place = async (page: Page) => Number(/position=([\d.]+)/.exec((await askEngine(page, 'transport')).join('\n'))![1]);
const lyrics = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().nodes.find(({ id }) => id === 'words')?.data.lyrics);
const say = async (page: Page, words: string) => {
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
};
const lit = (page: Page) => page.locator('.words__line[data-lit]');

const SONG = ['[Verse]', 'Night train rolling out of town', 'Every window is a star', '', '[Chorus: capo 2]', 'Carry me home, carry me home', 'As far as the tracks will go', 'And sing it till the morning'].join('\\n');

async function open(page: Page) {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, `track riff -> synth\nnotes riff 1 x12 C3 E3 G3 E3\ntempo 240\nnode words text.lyrics lyrics="${SONG}"`)).toMatchObject({ ok: true });
    await expect(page.locator('[data-canvas-node-root="words"]')).toBeVisible();
    await settleField(page);
    await page.evaluate(() => document.querySelector<HTMLElement>('[data-canvas-node-root="words"]')!.scrollIntoView());
}

test('words fill the screen, get their times by tapping along, and follow the song', async ({ page }) => {
    await open(page);
    await page.locator('[data-canvas-node-root="words"] .oj-node__title, [data-canvas-node-root="words"] header').first().click();
    await page.keyboard.press('e');
    await expect(page.locator('.words')).toBeVisible();
    await page.screenshot({ path: test.info().outputPath('open.png') });

    await page.getByRole('button', { name: 'Tap along' }).click();
    await expect.poll(() => place(page)).toBeGreaterThan(3.5);
    const tapped: number[] = [];
    for (let line = 0; line < 5; line++) {
        tapped.push(await place(page));
        if (line % 2) await page.locator('.words__sheet').click({ position: { x: 30, y: 300 } });
        else await page.keyboard.press('Enter');
        if (line === 2) await page.screenshot({ path: test.info().outputPath('tapping.png') });
        if (line < 4) await page.waitForTimeout(900);
    }
    // The last line has its time: that was all.
    await expect(page.getByRole('button', { name: 'Tap along' })).toBeVisible();
    const text = String(await lyrics(page));
    const at = [...text.matchAll(/^\[(\d+)(?:\.(\d))?\] \w/gm)].map(([, bar, beat]) => (Number(bar) - 1) * 4 + Number(beat ?? 1) - 1);
    expect(at).toHaveLength(5);
    at.forEach((beat, line) => expect(Math.abs(beat - tapped[line]!)).toBeLessThan(1.6));
    expect(text).toContain('[Chorus: capo 2]');

    // Stopped, a line that is pressed is where the song goes on.
    await page.keyboard.press('Space');
    await page.getByRole('button', { name: 'Every window is a star' }).click();
    await expect.poll(() => place(page)).toBe(at[1]);
    await expect(lit(page)).toHaveText('Every window is a star');
    await page.keyboard.press('ArrowDown');
    await expect(lit(page)).toHaveText('Carry me home, carry me home');
    await page.waitForTimeout(500);
    await page.screenshot({ path: test.info().outputPath('chorus.png') });
    await page.keyboard.press('Space');
    await expect(lit(page)).toHaveText('As far as the tracks will go');

    await page.keyboard.press('Space');
    await page.keyboard.press('Escape');
    await expect(page.locator('.words')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => lyrics(page)).toBe(SONG.replaceAll('\\n', '\n'));
});

test('a pad taps the next line, and goes on by a line while the song stands', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    await open(page);
    const pad = async (key: number) => {
        for (const bytes of [[0x99, key, 90], [0x89, key, 0]]) await page.evaluate((message) => (window as unknown as { __e2eMidi: { send(bytes: number[]): void } }).__e2eMidi.send(message), bytes);
    };
    await pad(36);
    await expect(page.getByRole('group', { name: 'Arturia MiniLab 3' })).toBeVisible();
    await say(page, 'show words');
    await expect(page.locator('.words')).toBeVisible();

    // The pad that is hit while the button is held is its pad, and the button does nothing.
    const button = page.getByRole('button', { name: 'Tap along' });
    await button.hover();
    await page.mouse.down();
    await page.waitForTimeout(150);
    await pad(38);
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.waitForTimeout(300);
    await expect(button).toBeVisible();

    await expect(lit(page)).toHaveText('Night train rolling out of town');
    await pad(38);
    await expect(lit(page)).toHaveText('Every window is a star');

    await button.click();
    await expect.poll(() => place(page)).toBeGreaterThan(9);
    await pad(38);
    await expect(lit(page)).toHaveText('Night train rolling out of town');
    // Stopped halfway, what was tapped is kept.
    await page.keyboard.press('Space');
    await expect(button).toBeVisible();
    expect(await lyrics(page)).toMatch(/^\[Verse\]\n\[\d+(\.\d)?\] Night train rolling out of town\nEvery window/);
});

test('words can be pasted in, and gone through by hand where no song plays', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    expect(await edit(page, 'node words text.lyrics')).toMatchObject({ ok: true });
    await say(page, 'show words');
    const field = page.locator('.words__first');
    await expect(field).toBeFocused();
    // As a page of chords on the web has them: over the words.
    await field.fill('G            D/F#        Em7\nNight train rolling out of town\n[slowly]\nC        G\nEvery window is a star   \nAm  C  G');
    await page.keyboard.press('Escape');
    await expect(page.locator('.words__line')).toHaveCount(2);
    expect(await lyrics(page)).toBe('[G]Night train r[D/F#]olling out o[Em7]f town\n[slowly]\n[C]Every win[G]dow is a star\n[Am C G]');
    await page.screenshot({ path: test.info().outputPath('pasted.png') });
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(lit(page)).toHaveText('Every window is a star');
    await page.setViewportSize({ width: 420, height: 720 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: test.info().outputPath('narrow.png') });
});
