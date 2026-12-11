import { expect, test, type Page } from '@playwright/test';
import { installWebMidiShim, VirtualMidiInput } from '../helpers/midi';
import { loadCoreFixture, needsPageCore, showArrangement, snapshot } from './coreSupport';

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

test('@journey J2 Recording Session on the core — count-in, punch, loop takes, newest take, undo', async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await installWebMidiShim(page);
    await loadCoreFixture(page, 'denseEdit');
    const midi = new VirtualMidiInput(page);

    // The keyboard on the canvas: a midi.in, and MIDI asked for on it, as a person does.
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['node keys midi.in', 'layout node keys place x=40 y=40']).then((a) => a.ok))).toBe(true);
    await page.getByRole('tablist', { name: 'Editing surface' }).getByRole('tab', { name: 'Canvas', exact: true }).click();
    const keys = page.locator('[data-canvas-node-root="keys"]');
    await keys.getByRole('button', { name: 'MIDI' }).click();
    await expect(keys.getByTestId('core-midi-pill')).toHaveText('MIDI 1');
    await expect(keys.getByTestId('core-midi-pill')).toHaveAccessibleDescription(/E2E Keys/);
    await showArrangement(page);

    // Armed, the track takes the midi.in as its input.
    const arm = page.getByRole('button', { name: /Arm .* for MIDI recording/i }).first();
    await arm.click();
    await expect(arm).toHaveAttribute('aria-pressed', 'true');

    const transport = page.getByRole('group', { name: 'Transport' });
    const metronome = transport.getByRole('button', { name: /^Metronome/ });
    await metronome.click({ button: 'right' });
    await page.getByRole('menu', { name: 'Count-in' }).getByRole('menuitemradio', { name: '1 bar' }).click();
    await expect(metronome).toHaveAccessibleName('Metronome, 1 bar count-in');
    await expect(page.getByRole('menu', { name: 'Count-in' })).toHaveCount(0);
    await metronome.click();
    await expect(metronome).toHaveAttribute('aria-pressed', 'true');

    await page.getByRole('button', { name: 'Punch', exact: true }).click();

    // Punch: the fixture punches bars 3 to 4. The chord is played inside it.
    const originalCount = await page.locator('.arrangement-clip').count();
    await transport.getByRole('button', { name: 'Record', exact: true }).click();
    await expect.poll(() => bar(page), { timeout: 20_000 }).toBe(3);
    await midi.sustain(true);
    await midi.chord([60, 64, 67], 104, 350, 0, 0);
    await midi.sustain(false);
    await expect.poll(() => bar(page), { timeout: 20_000 }).toBeGreaterThanOrEqual(5);
    await transport.getByRole('button', { name: 'Stop recording', exact: true }).click();
    await expect(page.locator('.arrangement-clip')).toHaveCount(originalCount + 1, { timeout: 15_000 });

    // Loop: three takes, each its own pass of recording.
    await page.getByRole('button', { name: 'Punch', exact: true }).click();
    await transport.getByRole('button', { name: 'Loop', exact: true }).click();
    for (let take = 0; take < 3; take++) {
        await transport.getByRole('button', { name: 'Record', exact: true }).click();
        await expect(transport.getByRole('button', { name: 'Stop recording', exact: true })).toBeVisible();
        await page.waitForTimeout(2_500); // past the count-in
        await midi.noteStorm({ notes: 4, startNote: 64 + take, spacingTick: 180, jitterMs: 2 });
        await page.waitForTimeout(300);
        await transport.getByRole('button', { name: 'Stop recording', exact: true }).click();
        await expect(page.locator('.arrangement-clip')).toHaveCount(originalCount + 2 + take, { timeout: 15_000 });
    }
    const afterTakes = await page.locator('.arrangement-clip').count();
    expect(afterTakes).toBe(originalCount + 4);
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
