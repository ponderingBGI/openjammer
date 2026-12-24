import { expect, test, type Locator, type Page } from '@playwright/test';
import { normalizeArrangement } from '../../src/song/normalize';
import { applyVerbs, type Verb } from '../../src/song/verbs';
import type { Arrangement } from '../../src/song/types';
import type { EditVerb } from '../../src/store/historyStore';
import { editsSaved, loadCoreFixture as loadFixture, needsPageCore, pageCoreReady, pointerDrag, snapshot, skipWithoutPageFiles } from './coreSupport';

/**
 * J3 on the new core, in a page: every edit family of the arrangement, by
 * pointer and keyboard, on the song the engine keeps, converges with the
 * replay of its verbs, and undo is the arrangement's alone.
 */

type Bridge = { verbLog(): EditVerb[]; history(): { cursor: number; entries: number; scopes: string[] }; selection(): { clipIds: string[] } };

const bridge = (page: Page) => page.evaluate(() => (window as unknown as { __openjammerE2E: Bridge }).__openjammerE2E.verbLog());
const documentClipCount = async (page: Page) => ((await snapshot(page)) as Arrangement).tracks.reduce((sum, track) => sum + track.clips.length, 0);

async function dragEdge(page: Page, clip: Locator, edge: 'start' | 'end', deltaX: number, modifiers: readonly ('Control' | 'Shift')[] = []) {
    const box = await clip.boundingBox();
    if (!box) throw new Error('Clip edge has no layout box');
    const x = edge === 'start' ? box.x + 2 : box.x + box.width - 2;
    const y = box.y + box.height / 2;
    for (const key of modifiers) await page.keyboard.down(key);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + deltaX, y, { steps: 12 });
    await page.mouse.up();
    for (const key of [...modifiers].reverse()) await page.keyboard.up(key);
}

/**
 * Click a clip somewhere that is actually ON it.
 *
 * A fixed 30px offset assumes every clip is at least 30px wide, and after the
 * range delete the first clip on the lane is the trimmed remainder — a sliver
 * only a few pixels across. Playwright then dispatches the click at a point the
 * lane owns, and the lane "intercepts pointer events". Clamp into the clip.
 */
async function clickClip(clip: Locator, fromLeft = 30) {
    const box = await clip.boundingBox();
    if (!box) throw new Error('Clip has no layout box');
    await clip.click({ position: { x: Math.max(2, Math.min(fromLeft, box.width / 2)), y: Math.min(34, box.height / 2) } });
}

async function selectRange(page: Page, fromX: number, toX: number) {
    const lane = page.locator('.arrangement-lane').first();
    const box = await lane.boundingBox();
    const header = await page.locator('.arrangement-track__header').first().boundingBox();
    if (!box || !header) throw new Error('Arrangement lane has no layout box');
    // The earlier gestures may have scrolled the song along: from the left edge of what is in view.
    const left = header.x + header.width;
    // The four-pixel strip above clips is real empty lane space and selects time.
    await page.mouse.move(left + fromX, box.y + 2);
    await page.mouse.down();
    await page.mouse.move(left + toX, box.y + 2, { steps: 10 });
    await page.mouse.up();
}

function canonical(document: Arrangement): Arrangement {
    const normalized = normalizeArrangement(document);
    // The allocator cursor is persistence metadata, not an authored verb. Entity
    // ids themselves remain in the byte comparison and therefore still prove
    // deterministic minting through every split/copy/paste operation.
    return { ...normalized, idCounter: 0 };
}

needsPageCore();

test('@journey J3 Editor\'s Hour on the core — every edit family converges with verb replay', async ({ page }) => {
    test.setTimeout(180_000);
    await loadFixture(page, 'denseEdit');
    // The core takes the fixture in as its song and binds each track to the
    // voice it makes for it (`coreSong.ts`): the verbs replay from that.
    const base = await snapshot(page) as Arrangement;
    const clips = page.locator('.arrangement-clip');

    // Magnetic absolute and relative snap are distinct real gestures.
    await pointerDrag(page, clips.nth(0), 43);
    await pointerDrag(page, clips.nth(1), 47, 0, ['Alt', 'Shift']);

    // Ripple move pushes the later material on the lane.
    const rippling = page.locator('.arrangement-corner [data-mark="ripple"]');
    await page.keyboard.press('r');
    await expect(rippling).toBeVisible();
    await pointerDrag(page, clips.nth(2), 42);
    await rippling.click();
    await expect(rippling).toHaveCount(0);

    // Split at a user-placed playhead, then trim and slip through pointer streams.
    const splitTarget = clips.nth(3);
    await clickClip(splitTarget, 28);
    const beforeSplit = await documentClipCount(page);
    const ruler = page.locator('.arrangement-ruler-viewport');
    const splitBox = await splitTarget.boundingBox();
    const rulerBox = await ruler.boundingBox();
    if (!splitBox || !rulerBox) throw new Error('Split gesture targets have no layout box');
    // On the bars, below the strip of the loop, which has presses of its own.
    await ruler.click({ position: { x: splitBox.x + splitBox.width / 2 - rulerBox.x, y: rulerBox.height - 4 } });
    await page.keyboard.press('s');
    await expect.poll(() => documentClipCount(page)).toBe(beforeSplit + 1);
    await dragEdge(page, clips.nth(0), 'end', -18);
    await dragEdge(page, clips.nth(1), 'start', 14);
    await pointerDrag(page, clips.nth(2), 29, 0, ['Control', 'Shift']);

    // Alt-copy, cut/paste, and repeat-paste all mint through production actions.
    const beforeCopy = await documentClipCount(page);
    await pointerDrag(page, clips.nth(4), 85, 0, ['Alt']);
    await expect.poll(() => documentClipCount(page)).toBe(beforeCopy + 1);
    // The copy: it lies on top, and with the split clip it covers all of the one before it.
    await clickClip(clips.nth(6));
    await page.keyboard.press('Control+x');
    await page.keyboard.press('Control+v');
    await page.keyboard.press('Control+v');
    await expect.poll(() => documentClipCount(page)).toBeGreaterThan(beforeCopy + 1);

    // Range selection and destructive range edit use the lane's pointer path.
    await selectRange(page, 24, 58);
    await expect(page.locator('.arrangement-range-selection')).toBeVisible();
    await page.keyboard.press('Delete');

    // Nudge an object, then prove selection undo and object undo are independent.
    // Overlapping clips can make the pointer select the frontmost object rather
    // than the locator's DOM node. Capture the production selection result, not
    // a potentially covered element's attribute; the nudge may also reorder the
    // rendered collection.
    await clickClip(clips.first());
    const nudgeSelection = await page.evaluate(() => (
        window as unknown as { __openjammerE2E: Bridge }
    ).__openjammerE2E.selection());
    expect(nudgeSelection.clipIds).toHaveLength(1);
    const selectedId = nudgeSelection.clipIds[0]!;
    await page.keyboard.press('ArrowRight');
    /*
     * Change the selection WITHOUT a pointer. By this point the copy, the two
     * pastes and the range delete have left clips overlapping on the lane, so a
     * click aimed at `clips.nth(1)` is intercepted by whichever clip is painted
     * over it — the very ambiguity the comment above warns about. All this step
     * needs is "the selection is now something else", so use the surface's own
     * select-all binding: a real production action with no geometry in it.
     */
    await page.keyboard.press('Control+a');
    await expect.poll(async () => {
        const selection = await page.evaluate(() => (window as unknown as { __openjammerE2E: Bridge }).__openjammerE2E.selection());
        return selection.clipIds.length;
    }).toBeGreaterThan(1);
    await page.keyboard.press('Control+Alt+z');
    await expect.poll(async () => {
        const selection = await page.evaluate(() => (window as unknown as { __openjammerE2E: Bridge }).__openjammerE2E.selection());
        return selection.clipIds;
    }).toEqual([selectedId]);
    const beforeObjectUndo = await snapshot(page);
    await page.keyboard.press('Control+z');
    expect(await snapshot(page)).not.toEqual(beforeObjectUndo);

    const finalDocument = await snapshot(page) as Arrangement;
    const editLog = (await bridge(page)).filter((item): item is Extract<EditVerb, { domain: 'arrangement' }> => item.domain === 'arrangement');
    const replayed = applyVerbs(normalizeArrangement(base), editLog.map((item) => item.verb as Verb)).next;
    expect(JSON.stringify(canonical(finalDocument))).toBe(JSON.stringify(canonical(replayed)));

    const history = await page.evaluate(() => (window as unknown as { __openjammerE2E: Bridge }).__openjammerE2E.history());
    expect(history.cursor).toBeGreaterThan(8);
    expect(history.scopes.slice(0, history.cursor).every((scope) => scope === 'arrangement')).toBe(true);

    // What follows is about what the page keeps: a browser that lets it keep no files plays unsaved.
    await skipWithoutPageFiles(page);
    // The song is the engine's, kept in the project: a reload brings back every clip where the edits left it.
    // The engine keeps whole ticks; a split at a playhead between ticks leaves a fraction on the page.
    const placed = (document: Arrangement) => document.tracks
        .flatMap((track) => track.clips.map((clip) => [track.name, clip.startTick, clip.lengthTick, clip.sourceStart ?? 0].map((v) => (typeof v === 'number' ? Math.round(v) : v)).join(' ')))
        .sort();
    // Every edit is the engine's and on disk before the reload: the reload is not a crash (J4 is).
    await editsSaved(page);
    await page.reload();
    await pageCoreReady(page);
    await expect.poll(async () => placed(await snapshot(page) as Arrangement), { timeout: 20_000 }).toEqual(placed(finalDocument));
});
