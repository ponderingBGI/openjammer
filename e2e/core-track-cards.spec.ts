import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { activateCore, bootCore, loudness, needsPageCore } from './journeys/coreSupport';
import { keyboardOn } from './helpers/keyboardOn';

/**
 * Sounds let go over the timeline: each has its track there and its card on the
 * canvas, heard through the speaker, to be cabled into effects
 * (`src/components/Nodes/TrackFace.tsx`). On the page's own engine.
 */

needsPageCore();

type Core = { __ojCore: { session: { patch: { wires: Map<string, string> }; edit(lines: string[]): Promise<{ ok: boolean }> } } };
const card = (page: Page, name: string) => page.locator('[data-canvas-node-root]').filter({ has: page.locator('.track-face') }).filter({ hasText: name });
const wave = (page: Page, name: string) => card(page, name).getByRole('slider');
const lanes = (page: Page) => page.locator('.arrangement-lane');
/** What the engine has cabled, but for the time, in an order of its own. */
const cabled = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([to, from]) => `${from} -> ${to}`).sort());

/** The same once no more come: a lane is there at once, the cables of its track one after the other a moment later. */
async function cabledAtRest(page: Page): Promise<string[]> {
    let last: string[] = [];
    await expect.poll(async () => {
        const before = last;
        last = await cabled(page);
        return last.length > 0 && last.join() === before.join();
    }, { intervals: [300] }).toBe(true);
    return last;
}

/** Let a MIDI file go there: eight notes on a bass, and eight on the drums, at 90 beats a minute. */
async function dropMidi(page: Page): Promise<void> {
    await page.evaluate(() => {
        const long = (value: number) => [value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255];
        const track = (...events: number[][]) => {
            const bytes = [...events.flat(), 0, 0xff, 0x2f, 0];
            return [0x4d, 0x54, 0x72, 0x6b, ...long(bytes.length), ...bytes];
        };
        const eight = (channel: number, pitch: number) => Array.from({ length: 8 }, () => [[0, 0x90 | channel, pitch, 110], [96, 0x80 | channel, pitch, 0]]).flat();
        const file = new Uint8Array([
            0x4d, 0x54, 0x68, 0x64, ...long(6), 0, 1, 0, 3, 0, 96,
            ...track([0, 0xff, 0x51, 3, 0x0a, 0x2c, 0x2b]), ...track([0, 0xc0, 33], ...eight(0, 40)), ...track(...eight(9, 38)),
        ]);
        const lane = document.querySelector('.arrangement-lane')!;
        const box = lane.getBoundingClientRect();
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([file], 'Groove.mid', { type: 'audio/midi' }));
        for (const type of ['dragenter', 'dragover', 'drop']) {
            lane.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 2, clientY: box.top + 20 }));
        }
    });
}

/** Let sounds go over the first lane of the timeline, as files from the desktop. */
async function dropSounds(page: Page, names: string[]): Promise<void> {
    await page.evaluate((names) => {
        const lane = document.querySelector('.arrangement-lane')!;
        const box = lane.getBoundingClientRect();
        const dataTransfer = new DataTransfer();
        names.forEach((name, at) => {
            // Two seconds of a tone, 16 bits, one channel.
            const rate = 48_000;
            const frames = rate * 2;
            const wav = new DataView(new ArrayBuffer(44 + frames * 2));
            const words = (from: number, text: string) => [...text].forEach((letter, i) => wav.setUint8(from + i, letter.charCodeAt(0)));
            words(0, 'RIFF'); wav.setUint32(4, 36 + frames * 2, true); words(8, 'WAVEfmt ');
            wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
            wav.setUint32(24, rate, true); wav.setUint32(28, rate * 2, true); wav.setUint16(32, 2, true); wav.setUint16(34, 16, true);
            words(36, 'data'); wav.setUint32(40, frames * 2, true);
            for (let i = 0; i < frames; i++) wav.setInt16(44 + i * 2, 12_000 * Math.sin((2 * Math.PI * 220 * (at + 1) * i) / rate), true);
            dataTransfer.items.add(new File([wav.buffer], name, { type: 'audio/wav' }));
        });
        for (const type of ['dragenter', 'dragover', 'drop']) {
            lane.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer, clientX: box.left + 10, clientY: box.top + 20 }));
        }
    }, names);
}

test('on an empty project a sound begins the song, and gets a speaker', async ({ page }) => {
    await activateCore(page);
    await dropSounds(page, ['Loop.wav']);
    await expect(card(page, 'Loop')).toBeVisible();
    await expect(lanes(page)).toHaveCount(1);
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(2);
    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
});

test('each sound has its card, is heard, and is moved through by its wave', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await dropSounds(page, ['Drums.wav', 'Bass.wav']);
    await expect(card(page, 'Drums')).toBeVisible();
    await expect(card(page, 'Bass')).toBeVisible();
    await expect(lanes(page)).toHaveCount(3);
    // In line under one another, over nothing.
    const [drums, bass] = await page.locator('.track-face').evaluateAll((faces) => faces.map((face) => face.closest('[data-canvas-node-root]')!.getBoundingClientRect().toJSON() as DOMRect));
    expect(Math.abs(drums!.x - bass!.x)).toBeLessThan(1);
    expect(bass!.y).toBeGreaterThan(drums!.y + drums!.height);

    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    await page.keyboard.press('Space');

    const box = (await wave(page, 'Bass').boundingBox())!;
    const span = Number(await wave(page, 'Bass').getAttribute('aria-valuemax')) - Number(await wave(page, 'Bass').getAttribute('aria-valuemin'));
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    const middle = Number(await wave(page, 'Bass').getAttribute('aria-valuemin')) + span / 2;
    await expect.poll(async () => Math.abs(Number(await wave(page, 'Bass').getAttribute('aria-valuenow')) - middle)).toBeLessThan(span / 50);
});

test('taken off the canvas a sound leaves the song too, and undo brings it back with its cables', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await dropSounds(page, ['Drums.wav', 'Bass.wav']);
    await expect(card(page, 'Bass')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as Core).__ojCore.session.edit(['node hall audio.reverb', 'layout node hall place x=760 y=250'])).then(({ ok }) => ok)).toBe(true);
    const hall = page.locator('[data-canvas-node-root="hall"]');
    await expect(hall).toBeVisible();
    await card(page, 'Drums').locator('[data-port-id="audio"]').first().dragTo(hall.locator('[data-port-id="audio"]').first());
    await expect.poll(async () => (await cabled(page)).some((wire) => wire.endsWith('-> hall.audio'))).toBe(true);

    const before = await cabledAtRest(page);
    await card(page, 'Drums').locator('.oj-node__header').click();
    await page.keyboard.press('Delete');
    await expect(card(page, 'Drums')).toHaveCount(0);
    await expect(lanes(page)).toHaveCount(2);
    await expect.poll(async () => (await cabled(page)).some((wire) => wire.endsWith('-> hall.audio'))).toBe(false);

    await page.keyboard.press('ControlOrMeta+z');
    await expect(card(page, 'Drums')).toBeVisible();
    await expect(lanes(page)).toHaveCount(3);
    await expect.poll(() => cabled(page)).toEqual(before);
});

test('an instrument taken off the canvas leaves the song with its track, and the keys play the one that stays', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const add = async (words: string) => {
        await page.keyboard.press('ControlOrMeta+k');
        await page.keyboard.type(words);
        await expect(page.getByRole('option').first()).toContainText(/bass/i);
        await page.keyboard.press('Enter');
    };
    const keep = async (lane: number) => {
        await page.keyboard.press('KeyZ', { delay: 150 });
        await page.keyboard.press('KeyC', { delay: 150 });
        await page.keyboard.press('Enter');
        await expect(page.locator('.arrangement-lane').nth(lane).locator('.arrangement-clip')).toHaveCount(1);
    };
    await keyboardOn(page);
    await keep(0);
    const bass = page.locator('[data-canvas-node-root="bass"]');
    await add('bass');
    await expect(bass).toBeVisible();
    await keep(1);
    await expect.poll(async () => (await cabled(page)).some((wire) => /^track-\S+\.notes -> bass\.notes$/.test(wire))).toBe(true);
    const played = async () => (await cabled(page)).filter((wire) => wire.startsWith('keys.notes'));
    const bassPlayed = await played();
    // A clip chosen puts its part under the hand, and the other one's gives it back.
    await page.locator('.arrangement-lane').nth(0).locator('.arrangement-clip').click();
    await expect.poll(played).toEqual(['keys.notes -> track-1.input']);
    await page.locator('.arrangement-lane').nth(1).locator('.arrangement-clip').click();
    await expect.poll(played).toEqual(bassPlayed);
    const made = await cabledAtRest(page);
    const cards = page.locator('[data-canvas-node-root]');
    await expect(cards).toHaveCount(4);

    const gone = async () => {
        await expect(lanes(page)).toHaveCount(1);
        await expect(cards).toHaveCount(3);
        await expect.poll(played).toEqual(['keys.notes -> track-1.input']);
    };
    await bass.locator('.oj-node__header').click();
    await page.keyboard.press('Delete');
    await gone();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(bass).toBeVisible();
    await expect(lanes(page)).toHaveCount(2);
    await expect.poll(() => cabled(page)).toEqual(made);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await gone();
});

test('a phrase undone with its instrument and brought back is played by it again', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('bass');
    await expect(page.getByRole('option').first()).toContainText(/bass/i);
    await page.keyboard.press('Enter');
    const bass = page.locator('[data-canvas-node-root="bass"]');
    await expect(bass).toBeVisible();
    await keyboardOn(page);
    await page.keyboard.press('KeyZ', { delay: 150 });
    await page.keyboard.press('Enter');
    const clips = page.locator('.arrangement-clip');
    await expect(clips).toHaveCount(1);
    await expect.poll(async () => (await cabled(page)).some((wire) => /^track-\S+\.notes -> bass\.notes$/.test(wire))).toBe(true);
    const made = await cabledAtRest(page);

    await page.keyboard.press('ControlOrMeta+z');
    await expect(clips).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(bass).toHaveCount(0);
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(3);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(bass).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(clips).toHaveCount(1);
    await expect.poll(() => cabled(page)).toEqual(made);
});

test('the parts of a MIDI file come with their instruments, are heard, and go and come back as one step', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const before = await cabledAtRest(page);
    await dropMidi(page);
    const instrument = (id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
    await expect(instrument('bass')).toBeVisible();
    await expect(instrument('drums')).toBeVisible();
    await expect(page.locator('.arrangement-track__name')).toHaveText(['Bass', 'Drums', 'Synth']); // The synth nothing plays yet has its low lane below.
    const tempo = () => page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('transport')?.sets.get('bpm'));
    expect(Number(await tempo())).toBeCloseTo(90, 1);
    const made = await cabledAtRest(page);

    // Each lane is as loud as its own part, though they share the speaker.
    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
    const levels = page.locator('.arrangement-track__sound');
    for (const lane of [0, 1]) await expect.poll(() => levels.nth(lane).evaluate((strip) => strip.getBoundingClientRect().width)).toBeGreaterThan(1);
    await page.keyboard.press('Space');

    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(() => cabled(page)).toEqual(before);
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(3);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(() => cabled(page)).toEqual(made);
    await expect.poll(async () => Number(await tempo())).toBeCloseTo(90, 1);
});

test('let go below them all a clip gets a track of its own, heard as before, and Alt leaves it there too', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await bootCore(page, { project: 'example' });
    await dropSounds(page, ['Drums.wav']);
    await expect(card(page, 'Drums')).toBeVisible();
    await expect(lanes(page)).toHaveCount(2);
    await keyboardOn(page);
    await page.keyboard.press('z', { delay: 300 });
    await page.keyboard.press('Enter');
    const clips = page.locator('.arrangement-clip');
    await expect(clips).toHaveCount(2);
    // Behind an effect, as the one it comes from.
    const cable = (lines: string[]) => page.evaluate((lines) => (window as unknown as Core).__ojCore.session.edit(lines), lines);
    expect(await cable(['node dark audio.lowpass'])).toMatchObject({ ok: true });
    const synth = (await cabled(page)).find((line) => line.endsWith('-> mix.a') || line.endsWith('-> out.audio'))!;
    const [from, to] = synth.split(' -> ');
    expect(await cable([`unwire ${to}`, `wire ${from} -> dark.audio`, `wire dark.audio -> ${to}`])).toMatchObject({ ok: true });
    const before = await cabledAtRest(page);
    const there = await page.locator('[data-canvas-node-root]').count();

    const pull = async (clip: Locator, copy: boolean) => {
        const box = (await clip.boundingBox())!;
        const below = (await page.locator('.arrangement-lanes').boundingBox())!;
        if (copy) await page.keyboard.down('Alt');
        // Under its gain line.
        await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.8);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2, box.y + box.height, { steps: 4 });
        await page.mouse.move(box.x + box.width / 2, below.y + below.height + 30, { steps: 6 });
        await expect(page.locator('.arrangement-lane-to-be')).toHaveCount(1);
        await page.mouse.up();
        if (copy) await page.keyboard.up('Alt');
        await expect(page.locator('.arrangement-lane-to-be')).toHaveCount(0);
    };
    const song = () => page.evaluate(() => (window as unknown as { __openjammerE2E: { snapshot(): { tracks: Array<{ name: string; color?: string; clips: unknown[] }> } } }).__openjammerE2E.snapshot().tracks.map(({ name, color, clips }) => ({ name, color, clips: clips.length })));

    await pull(clips.nth(1), false);
    await expect(lanes(page)).toHaveCount(3);
    expect((await song()).map(({ name, clips }) => [name, clips])).toContainEqual(['Drums', 0]);
    expect((await song()).at(-1)).toMatchObject({ name: 'Drums', clips: 1 });
    // The one it left stays, empty; the new one is a card of the same kind, heard as well.
    await expect(card(page, 'Drums')).toHaveCount(2);
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(there + 1);
    await page.keyboard.press('Control+z');
    await expect(lanes(page)).toHaveCount(2);
    expect(await cabledAtRest(page)).toEqual(before);

    await pull(clips.nth(0), true);
    await expect(lanes(page)).toHaveCount(3);
    await expect(page.locator('.arrangement-clip.is-selected')).toHaveCount(1);
    const colours = (await song()).map(({ color }) => color);
    expect(new Set(colours).size).toBe(3);
    const after = await cabledAtRest(page);
    const mixed = after.find((line) => line.endsWith('-> dark.audio'))!.split('.')[0];
    expect(after.filter((line) => line.includes(`-> ${mixed}.`))).toHaveLength(2);
    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
});

test('pulled onto the track of an instrument a sound is still heard', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await bootCore(page, { project: 'example' });
    await dropSounds(page, ['Drums.wav']);
    await expect(card(page, 'Drums')).toBeVisible();
    const clip = page.locator('.arrangement-clip');
    await expect(clip).toHaveCount(1);
    const box = (await clip.boundingBox())!;
    const onto = (await page.locator('.arrangement-lane').first().boundingBox())!;
    // Under its gain line.
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.8);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.7, { steps: 4 });
    await page.mouse.move(box.x + box.width / 2, onto.y + onto.height * 0.7, { steps: 6 });
    await page.mouse.up();
    await expect(page.locator('.arrangement-lane').first().locator('.arrangement-clip')).toHaveCount(1);
    await page.keyboard.press('Home');
    await page.keyboard.press('Space');
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
});

test('a card and its lane wear one colour, and choosing one shows the other', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    await dropMidi(page);
    const instrument = (id: string) => page.locator(`[data-canvas-node-root="${id}"] .oj-node`);
    const track = (name: string) => page.locator('.arrangement-track').filter({ hasText: name });
    const tint = (of: Locator) => of.evaluate((element) => getComputedStyle(element).getPropertyValue('--track-tint'));
    await expect(instrument('bass')).toHaveAttribute('data-lane');
    expect(await tint(instrument('bass'))).toBe(await tint(track('Bass').locator('.arrangement-track__header')));
    expect(await tint(instrument('bass'))).not.toBe(await tint(instrument('drums')));

    await instrument('bass').locator('.oj-node__header').click();
    await expect(track('Bass')).toHaveClass(/is-card-chosen/);
    await expect(track('Drums')).not.toHaveClass(/is-card-chosen/);

    // What was dropped is still chosen, both clips of it: a lane chosen after them is the only one.
    await track('Drums').locator('.arrangement-track__header').click({ position: { x: 30, y: 6 } });
    await expect(instrument('drums')).toHaveAttribute('data-lane', 'chosen');
    await expect(instrument('bass')).toHaveAttribute('data-lane', 'open');
});
