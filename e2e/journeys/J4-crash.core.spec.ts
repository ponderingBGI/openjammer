import { expect, test, type Page } from '@playwright/test';
import type { Arrangement } from '../../src/song/types';
import { arrangementForExport } from '../../src/song/project';
import { installWebMidiShim, VirtualMidiInput } from '../helpers/midi';
import { askEngine, skipWithoutPageFiles, loadCoreFixture, needsPageCore, openCoreStarter, pageCoreReady, pointerDrag, showArrangement, showCanvas, snapshot } from './coreSupport';

/**
 * J4 on the new core, in a page. There is nothing to recover on the core:
 * every edit is written to the project's log as the engine takes it, and
 * the page opens the project from the log (docs/browser-core.md, "Saving is
 * never asked for"). So the crash here is a reload in which nothing runs on
 * the way out (no `pagehide`, as when a tab's process dies), and what must
 * come back is everything the engine took before it.
 */
needsPageCore();

/** From now on this page runs nothing as it goes: no `pagehide` handler, as when its process dies. */
async function armCrash(page: Page): Promise<void> {
    await page.evaluate(() => {
        window.addEventListener('pagehide', (event) => event.stopImmediatePropagation(), { capture: true });
        window.addEventListener('beforeunload', (event) => event.stopImmediatePropagation(), { capture: true });
    });
}

/** The size of every project's log, to know when the page has written what it took. */
const logSizes = (page: Page) =>
    page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const projects = await (await root.getDirectoryHandle('openjammer-core')).getDirectoryHandle('projects');
        const sizes: number[] = [];
        for await (const [, handle] of (projects as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
            if (handle.kind !== 'directory') continue;
            const log = await (handle as FileSystemDirectoryHandle).getFileHandle('log').catch(() => null);
            if (log) sizes.push((await log.getFile()).size);
        }
        return sizes.join(',');
    });

/** Wait until the logs have not grown for half a second: each edit's write has resolved. */
async function written(page: Page): Promise<void> {
    let last = '';
    let since = Date.now();
    await expect.poll(async () => {
        const now = await logSizes(page);
        if (now !== last) {
            last = now;
            since = Date.now();
            return false;
        }
        return Date.now() - since >= 500;
    }, { intervals: [100], timeout: 15_000 }).toBe(true);
}

const noteCount = (arrangement: Arrangement) => Object.values(arrangement.sources ?? {})
    .reduce((total, source) => total + (source.kind === 'midi' ? source.notes.length : 0), 0);

test('@journey J4 Crash on the core — an unclean mid-edit reload keeps the patch and the song', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openCoreStarter(page, 'First Light');
    await skipWithoutPageFiles(page);
    const clip = page.locator('.arrangement-clip').first();
    await pointerDrag(page, clip, 46);
    // And an edit of the patch beside it: a node added, with its place.
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } }).__ojCore.session.edit(['node verb audio.reverb mix=0.3', 'layout node verb place x=60 y=60']).then((a) => a.ok))).toBe(true);
    const before = await snapshot(page) as Arrangement;
    const patchBefore = (await askEngine(page, 'patch')).sort();
    await written(page);

    await armCrash(page);
    await page.reload();
    await pageCoreReady(page);
    await showArrangement(page);
    await expect.poll(async () => arrangementForExport(await snapshot(page) as Arrangement).tracks.length, { timeout: 20_000 }).toBe(before.tracks.length);
    const placed = (document: Arrangement) => arrangementForExport(document).tracks.map((t) => t.clips.map((c) => [c.startTick, c.lengthTick, c.sourceId].join(' ')));
    await expect.poll(async () => placed(await snapshot(page) as Arrangement)).toEqual(placed(before));
    expect((await askEngine(page, 'patch')).sort()).toEqual(patchBefore);
    // Nothing to say: the page did not lose anything, so it shows nothing about it.
    await expect(page.getByTestId('web-save-pill')).toHaveCount(0);
    expect(errors).toEqual([]);
});

/**
 * An in-flight take on the core is the engine's until recording stops; a
 * page has no take journal (docs/browser-core.md, the sixth step), so this
 * journey runs up to the take and stops there.
 */
async function recordIntoTheEngine(page: Page, midi: VirtualMidiInput): Promise<number> {
    await loadCoreFixture(page, 'denseEdit');
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }> } } }).__ojCore.session.edit(['node keys midi.in', 'layout node keys place x=40 y=40']).then((a) => a.ok))).toBe(true);
    await showCanvas(page);
    await page.locator('[data-canvas-node-root="keys"]').getByRole('button', { name: 'MIDI' }).click();
    await expect(page.locator('[data-canvas-node-root="keys"]').getByTestId('core-midi-pill')).toHaveText('MIDI 1');
    await showArrangement(page);
    await written(page);
    const beforeNotes = noteCount(await snapshot(page) as Arrangement);
    await page.getByRole('button', { name: /Arm .* for MIDI recording/i }).first().click();
    await page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Record', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Stop recording', exact: true })).toBeVisible();
    // Played once the engine's transport rolls, as a person plays once the playhead moves.
    await expect.poll(async () => (await askEngine(page, 'transport')).join(' '), { timeout: 10_000 }).toMatch(/\bplaying\b/);
    await midi.noteStorm({ notes: 8, startNote: 60, spacingTick: 180, jitterMs: 1 });
    expect(await midi.sentCount()).toBeGreaterThanOrEqual(16);
    return beforeNotes;
}

test('@journey J4 Crash on the core — a MIDI take being recorded reaches the engine', async ({ page }) => {
    test.setTimeout(120_000);
    await installWebMidiShim(page);
    const midi = new VirtualMidiInput(page);
    const beforeNotes = await recordIntoTheEngine(page, midi);
    await page.waitForTimeout(300);
    // Stopped cleanly, it is a take in the song, kept in the log.
    await page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Stop recording', exact: true }).click();
    await expect.poll(async () => noteCount(await snapshot(page) as Arrangement), { timeout: 15_000 }).toBeGreaterThanOrEqual(beforeNotes + 8);
});

test('@journey J4 Crash on the core — an in-flight MIDI take survives an unclean reload', async ({ page }) => {
    test.fixme(true, 'Product gap: a page has no take journal; a take is kept only once recording stops (docs/browser-core.md, sixth step)');
    test.setTimeout(120_000);
    await installWebMidiShim(page);
    const midi = new VirtualMidiInput(page);
    const beforeNotes = await recordIntoTheEngine(page, midi);
    await armCrash(page);
    await page.reload(); // deliberately no Stop
    await pageCoreReady(page);
    await expect.poll(async () => noteCount(await snapshot(page) as Arrangement)).toBeGreaterThanOrEqual(beforeNotes + 8);
    const recovered = await snapshot(page) as Arrangement;
    const takes = recovered.tracks.flatMap((track) => track.clips).filter((clip) => clip.name?.startsWith('Take '));
    expect(takes.length).toBeGreaterThan(0);
});
