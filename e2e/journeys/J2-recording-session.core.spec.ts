import { expect, test, type Page } from '@playwright/test';
import { installWebMidiShim, VirtualMidiInput } from '../helpers/midi';
import { fieldMetrics, loadCoreFixture, needsPageCore, showArrangement, showCanvas, snapshot } from './coreSupport';
import { laneHead, laneTool } from '../helpers/laneHead';

/**
 * J2 on the new core, in a page: a MIDI keyboard plays into the patch's
 * `midi.in`, a track is armed, and the engine records on its own transport,
 * with the count-in, the punch range and the loop, then gives each pass
 * back as a take. The notes go in through Web MIDI as a person's keyboard
 * sends them; where they land is where the engine's transport is.
 */
needsPageCore();

type Session = { edit(lines: string[]): Promise<{ ok: boolean }> };

/** The transport's bar, as the pill says it (`Playhead at 3.1` is bar 3). */
async function bar(page: Page): Promise<number> {
    const label = (await page.locator('.oj-transport__position').getAttribute('aria-label')) ?? '';
    return Number.parseInt(label.replace(/^Playhead at\s*/, ''), 10);
}

/** The fixture's loop, bars 9 to 12 (`denseEdit`: beats 32 to 48). */
const LOOP_FIRST_BAR = 9;
const LOOP_LAST_BAR = 12;
const LOOP_FIRST_TICK = 8 * 4 * 960;

/** Put the playhead at the start of a bar, from the bars row of the ruler, as a person does. */
async function seekToBar(page: Page, target: number): Promise<void> {
    const { pxPerTick, ticksPerBar } = await fieldMetrics(page);
    const clip = page.locator('.arrangement-clip').first();
    const id = await clip.getAttribute('data-clip-id');
    const placed = (await snapshot(page) as { tracks: Array<{ clips: Array<{ id?: string; startTick: number }> }> }).tracks.flatMap((track) => track.clips).find((item) => item.id === id)!;
    const clipBox = (await clip.boundingBox())!;
    const ruler = page.locator('.arrangement-ruler-viewport');
    const rulerBox = (await ruler.boundingBox())!;
    // A little into the bar, so the bar is that one however the scrub snaps.
    const x = clipBox.x + ((target - 1) * ticksPerBar + ticksPerBar / 8 - placed.startTick) * pxPerTick;
    expect(x, 'the bar is on screen').toBeLessThan(rulerBox.x + rulerBox.width);
    // The bars row: the brace row above it belongs to the loop's range (see J3).
    await ruler.click({ position: { x: x - rulerBox.x, y: rulerBox.height - 4 } });
}

test('@journey J2 Recording Session on the core — count-in, punch, loop takes, newest take, undo', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await installWebMidiShim(page);
    await loadCoreFixture(page, 'denseEdit');
    const midi = new VirtualMidiInput(page);

    // The keyboard on the canvas: a midi.in, and MIDI asked for on it, as a person does.
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['node keys midi.in', 'layout node keys place x=40 y=40']).then((a) => a.ok))).toBe(true);
    await showCanvas(page);
    const keys = page.locator('[data-canvas-node-root="keys"]');
    await keys.getByRole('button', { name: 'MIDI' }).click();
    // The card is the device now.
    await expect(keys.getByText('E2E Keys')).toBeVisible();
    await showArrangement(page);

    // Armed, the track takes the midi.in as its input.
    await laneTool(page, laneHead(page), 'Record into it');
    await expect(laneHead(page).getByRole('button', { name: /^Disarm .* for MIDI recording/ })).toBeVisible();

    const transport = page.getByRole('group', { name: 'Transport' });
    const metronome = transport.getByRole('button', { name: /^Metronome/ });
    // Pulled back to count in a bar, which does not switch it on.
    const rod = (await metronome.boundingBox())!;
    const [x, y] = [rod.x + rod.width / 2, rod.y + rod.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - 22, y, { steps: 4 });
    await page.mouse.up();
    await expect(metronome).toHaveAccessibleName('Metronome, 1 bar count-in');
    await expect(metronome).toHaveAttribute('aria-pressed', 'false');
    await metronome.click();
    await expect(metronome).toHaveAttribute('aria-pressed', 'true');

    // A press on the punch range on the ruler turns it on and off.
    const punch = page.locator('.arrangement-punch-brace');
    await punch.click();
    await expect(punch).toHaveClass(/is-on/);

    // Punch: the fixture punches bars 3 to 4. The chord is played inside it.
    const originalCount = await page.locator('.arrangement-clip').count();
    await transport.getByRole('button', { name: 'Record', exact: true }).click();
    await expect.poll(() => bar(page), { timeout: 20_000 }).toBe(3);
    await midi.sustain(true);
    await midi.chord([60, 64, 67], 104, 350);
    await midi.sustain(false);
    await expect.poll(() => bar(page), { timeout: 20_000 }).toBeGreaterThanOrEqual(5);
    await transport.getByRole('button', { name: 'Stop recording', exact: true }).click();
    await expect(page.locator('.arrangement-clip')).toHaveCount(originalCount + 1, { timeout: 15_000 });

    /*
     * Loop: one Record across three passes of the loop. The fixture loops bars
     * 9 to 12 (`denseEdit`); the playhead is put at the loop's start, and each
     * time it wraps the pass ends and the next begins. A different phrase is
     * played in each pass, so each pass must come back as its own take.
     */
    await punch.click();
    await transport.getByRole('button', { name: 'Loop', exact: true }).click();
    await seekToBar(page, LOOP_FIRST_BAR);
    await expect.poll(() => bar(page)).toBe(LOOP_FIRST_BAR);
    const beforeLoop = await page.locator('.arrangement-clip').count();
    await transport.getByRole('button', { name: 'Record', exact: true }).click();
    for (let pass = 0; pass < 3; pass++) {
        // Into the pass: past the count-in (first pass) or the wrap (the others).
        await expect.poll(() => bar(page), { timeout: 30_000, message: `pass ${pass + 1} rolls in the loop` }).toBe(LOOP_FIRST_BAR + 1);
        await midi.noteStorm({ notes: 4, startNote: 64 + pass * 5, jitterMs: 2 });
        // A pass ends where the loop wraps; the last one ends at Stop, still in the loop.
        if (pass < 2) {
            await expect.poll(() => bar(page), { timeout: 30_000, message: `pass ${pass + 1} reaches the loop's last bar` }).toBe(LOOP_LAST_BAR);
            await expect.poll(() => bar(page), { timeout: 30_000, message: `the loop wraps after pass ${pass + 1}` }).toBe(LOOP_FIRST_BAR);
        }
    }
    await transport.getByRole('button', { name: 'Stop recording', exact: true }).click();
    // The first pass lies whole under the second, which is as long: it is seen where the takes lie open. The third ended early.
    await expect(page.locator('.arrangement-clip')).toHaveCount(beforeLoop + 2, { timeout: 15_000 });
    {
        const loopDoc = await snapshot(page) as { tracks: Array<{ clips: Array<{ layerIndex?: number; name?: string; sourceId: string; startTick: number }> }>; sources?: Record<string, { notes?: Array<{ pitch: number }> }> };
        const passes = loopDoc.tracks.flatMap((track) => track.clips).filter((clip) => clip.name?.startsWith('Take ') && clip.startTick >= LOOP_FIRST_TICK);
        expect(passes, 'each pass of the loop is its own take').toHaveLength(3);
        // Each holds the phrase played in its pass, and no other: the passes are apart.
        const pitches = passes.map((take) => [...new Set((loopDoc.sources?.[take.sourceId]?.notes ?? []).map((note) => note.pitch))].sort((a, b) => a - b));
        const phrase = (start: number) => [start, start + 1, start + 2, start + 3];
        expect([...pitches].sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0)), 'the passes hold their own phrases, whole').toEqual([phrase(64), phrase(69), phrase(74)]);
        // Each pass is put on the layer above the last.
        const layers = passes.map((take) => take.layerIndex ?? 0);
        expect(new Set(layers).size, `each pass on its own layer: ${layers.join(',')}`).toBe(3);
    }
    const afterTakes = await page.locator('.arrangement-clip').count();
    expect(afterTakes).toBe(originalCount + 3);
    expect(await midi.sentCount()).toBeGreaterThan(20);

    const document = await snapshot(page) as { tracks: Array<{ clips: Array<{ layerIndex?: number; mute?: boolean; name?: string; sourceId: string }> }>; sources?: Record<string, { kind: string; notes?: unknown[] }> };
    const takes = document.tracks.flatMap((track) => track.clips).filter((clip) => clip.name?.startsWith('Take '));
    expect(takes.length).toBeGreaterThanOrEqual(4);
    // Every take holds what was played into it.
    for (const take of takes) expect(document.sources?.[take.sourceId]?.notes?.length ?? 0).toBeGreaterThan(0);
    const newest = takes.at(-1)!;
    expect(newest.mute).not.toBe(true);
    expect(newest.layerIndex ?? 0).toBeGreaterThanOrEqual(Math.max(0, ...takes.slice(0, -1).map((take) => take.layerIndex ?? 0)));

    await page.locator('[data-surface-root="arrangement"]').focus();
    await page.keyboard.press('Control+z');
    await expect(page.locator('.arrangement-clip')).toHaveCount(afterTakes - 1);
    expect(errors).toEqual([]);
});
