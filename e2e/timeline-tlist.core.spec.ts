/**
 * ON THE NEW CORE, IN A PAGE: this is `timeline-tlist.spec.ts` on the engine
 * in the page, the song the engine keeps and its own transport. No probe
 * stands in for the transport here: it is the engine's, so Play really rolls
 * and the pill says Pause while it does. Where an item differs on the core,
 * the test says so where it differs.
 *
 * W6-E2E — the §11 acceptance list of the New DNA timeline interaction spec.
 *
 * One `test()` per T-item, named `T<n> — <the spec's own title>`, asserting the
 * spec's OBSERVABLE outcome: the document through `window.__openjammerE2E`
 * where §11 says "assert document state", DOM geometry only where geometry IS
 * the contract (pixel-lock, virtualization, the sky band), and `history()`
 * where the law is "one gesture, one undo".
 *
 * Two things are worth knowing before reading further.
 *
 * 1. SOME T-ITEMS ARE NOT E2E ITEMS. T37/T40/T41/T42 are named in §11 as unit
 *    gates over pure functions and token files, and T38 is J3, which already
 *    asserts verb-replay convergence and is §11's own "keep as the regression
 *    gate". Re-implementing them here would fork the gate, which is exactly
 *    what the covenant forbids. They are `test.skip` with the owning file
 *    named, and this lane's report verifies those owners are green.
 *
 * 2. GRIP GEOMETRY IS LOAD-BEARING. `clipGrabPoint` keeps every clip press
 *    clear of the header column's `col-resize` grip (6px, `z-index: 20`), which
 *    otherwise silently swallows the press on any clip starting at tick 0. And
 *    every geometric assertion measures AFTER the surface's entry animation, via
 *    `settleField` — `surface-transition-in` scales the whole surface from
 *    1.015, so an early `getBoundingClientRect` is 1.5% short of the truth.
 *
 * 3. THREE ITEMS WERE `test.fixme` OVER A REAL PRODUCT GAP, never over a flaky
 *    harness: T19b (canvas `E` eaten by the note row), T27 (no shipped path
 *    calls `stop()` twice) and T39 (no `touch-action`, so Chromium cancels every
 *    touch drag). All are FIXED and live, each pinned by a unit test.
 */

import { expect, test, type Page } from '@playwright/test';
import type { Arrangement } from '../src/song/types';
import { installWebMidiShim, VirtualMidiInput } from './helpers/midi';
import { keyboardOn } from './helpers/keyboardOn';
import { laneHead, laneTool } from './helpers/laneHead';
import {
    askEngine,
    bootCore,
    bridge,
    clipCount,
    clipGrabPoint,
    documentJson,
    dragBy,
    dragClip,
    dragClipEdge,
    emptySquare,
    fieldMetrics,
    flatClips,
    focusArrangement,
    goInsideClip,
    historyLength,
    insideClip,
    endPlaying,
    isRolling,
    loudness,
    loadCoreFixture,
    locationsOf,
    lowerTimeline,
    needsPageCore,
    showCanvas,
    openCorePaperSketch,
    playButton,
    playheadDisplay,
    releaseDrag,
    selectionOf,
    settleField,
    snapshot,
    verbLogOf,
    visibleSurface,
    zoomIn,
    zoomToBarWidth,
    type FieldMetrics,
} from './journeys/coreSupport';

needsPageCore();

// ─────────────────────────────────────────────────────────────────────────────
// Local helpers — everything that is about THIS list rather than about booting.
// ─────────────────────────────────────────────────────────────────────────────

const clips = (page: Page) => page.locator('.arrangement-clip');
const lanes = (page: Page) => page.locator('.arrangement-lane');
const dragGhost = (page: Page) => page.locator('[data-drag-ghost]');
const snapIndicator = (page: Page) => page.locator('.arrangement-snap-indicator');

/** Collect uncaught exceptions for the "no `pageerror`" halves of §11. */
function collectPageErrors(page: Page): string[] {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
    return errors;
}

/** Where a tick sits on screen right now. */
const tickToX = (metrics: FieldMetrics, tick: number) => metrics.headerRight + tick * metrics.pxPerTick - metrics.scrollLeft;

/**
 * Put the grid on a named unit through the shipped `[` / `]` bindings.
 *
 * The default is `adaptive`, which is deliberately zoom-dependent — good for a
 * player, useless for an assertion about WHICH anchor snap chose. Every snap
 * test therefore names its grid first.
 */
async function setGridUnit(page: Page, unit: 'none' | 'bar' | 'beat' | '1/4' | '1/8' | '1/16'): Promise<void> {
    // The mark in the ruler's corner: there once a grid was chosen, away while the grid follows the zoom.
    const mark = page.locator('.arrangement-corner [data-mark="grid"]');
    const chosen = async () => ((await mark.count()) ? await mark.getAttribute('data-grid') : 'adaptive');
    const order = ['none', 'bar', 'beat', '1/2', '1/4', '1/8', '1/16', '1/32'];
    await focusArrangement(page);
    for (let attempt = 0; attempt < 12; attempt += 1) {
        const current = (await chosen()) ?? '';
        if (current === unit) return;
        const from = order.indexOf(current);
        const to = order.indexOf(unit);
        // `adaptive` is not in the ladder; one `]` lands on `bar`, the bottom rung.
        await page.keyboard.press(from < 0 ? ']' : from < to ? ']' : '[');
        await expect.poll(chosen).not.toBe(current);
    }
    throw new Error(`Could not put the grid on ${unit}`);
}

/** The lowest pitch a note can have (MIDI 0): a move that would go below it is clamped there (`moveNotes`). */
const PITCH_FLOOR = 0;

/** The notes of the MIDI source a clip is a window onto. */
async function notesOfClip(page: Page, clipId: string): Promise<Array<{ id?: string; tick: number; durTick: number; pitch: number; vel?: number }>> {
    const document_ = await snapshot(page) as { sources?: Record<string, { kind: string; notes?: Array<{ id?: string; tick: number; durTick: number; pitch: number; vel?: number }> }> };
    const clip = (await flatClips(page)).find((item) => item.id === clipId);
    if (!clip) throw new Error(`No clip ${clipId}`);
    const source = document_.sources?.[clip.sourceId];
    return source?.kind === 'midi' ? (source.notes ?? []) : [];
}

/** The hands on the notes of the clip one is inside of, where the note keys live. */
const focusNotes = (page: Page) => insideClip(page).focus();

// ─────────────────────────────────────────────────────────────────────────────
// §1 / §3 — the gesture laws
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §1/§3 — gestures (core)', () => {
    test('T1 — One gesture = one undo', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const before = await documentJson(page);
        const cursor = await historyLength(page);

        await dragClip(page, clips(page).first(), 60);

        await expect.poll(() => historyLength(page)).toBe(cursor + 1);
        await focusArrangement(page);
        await page.keyboard.press('Control+z');
        await expect.poll(() => documentJson(page)).toBe(before);
    });

    test('T2 — Drag threshold', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const cursor = await historyLength(page);
        const start = (await flatClips(page))[0]!.startTick;

        await dragClip(page, clips(page).first(), 3, 0, { steps: 3 });

        expect(await historyLength(page)).toBe(cursor);
        expect((await flatClips(page))[0]!.startTick).toBe(start);
    });

    test('T3 — Escape aborts', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const before = await documentJson(page);
        const cursor = await historyLength(page);

        await dragClip(page, clips(page).first(), 80, 0, { hold: true, dwell: 120 });
        await expect(dragGhost(page)).toBeVisible();
        await page.keyboard.press('Escape');
        await releaseDrag(page);

        await expect(dragGhost(page)).toHaveCount(0);
        await expect.poll(() => documentJson(page)).toBe(before);
        expect(await historyLength(page)).toBe(cursor);
    });

    test('T4 — Magnetic snap radius', async ({ page }) => {
        await openCorePaperSketch(page);
        await setGridUnit(page, 'bar');
        await zoomToBarWidth(page, 200);
        const metrics = await fieldMetrics(page);

        // Aim ten pixels PAST the next bar line: inside the 12px grid magnet.
        await dragClip(page, clips(page).first(), Math.round(metrics.pxPerBar) + 10, 0, { hold: true, dwell: 150 });
        await expect(snapIndicator(page)).toHaveCount(1);
        await releaseDrag(page);

        const moved = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;
        expect(moved.startTick).toBe(metrics.ticksPerBar);
    });

    test('T5 — Snap override', async ({ page }) => {
        await openCorePaperSketch(page);
        await setGridUnit(page, 'bar');
        const barWidth = await zoomToBarWidth(page, 200);
        const metrics = await fieldMetrics(page);
        const deltaX = Math.round(barWidth) + 10;

        // Ctrl goes down only once the pointer is already moving: press-phase
        // Ctrl means "toggle selection", move-phase Ctrl means "invert snap".
        await dragClip(page, clips(page).first(), deltaX, 0, { moveModifiers: ['Control'] });

        const moved = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;
        const raw = deltaX / metrics.pxPerTick;
        expect(moved.startTick % metrics.ticksPerBar).not.toBe(0);
        expect(Math.abs(moved.startTick - raw)).toBeLessThanOrEqual(2);
    });

    test('T6 — Axis lock (BC-12)', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const before = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;

        await dragClip(page, clips(page).first(), 60, 40, { modifiers: ['Shift'] });

        const after = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;
        expect(after.trackId).toBe(before.trackId);
        expect(after.startTick).not.toBe(before.startTick);
    });

    test('T7 — Copy-drag threshold', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const before = await clipCount(page);
        const cursor = await historyLength(page);
        const from = await clipGrabPoint(page, clips(page).first());

        await page.keyboard.down('Alt');
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(from.x + 8, from.y, { steps: 4 });
        await page.waitForTimeout(150);
        expect(await clipCount(page), 'eight pixels is under the 12px copy threshold').toBe(before);

        await page.mouse.move(from.x + 40, from.y, { steps: 8 });
        await page.mouse.up();
        await page.keyboard.up('Alt');

        await expect.poll(() => clipCount(page)).toBe(before + 1);
        expect(await historyLength(page)).toBe(cursor + 1);
    });

    test('T8 — Trim preserves the source window (BC-17)', async ({ page }) => {
        await openCorePaperSketch(page);
        await setGridUnit(page, 'bar');
        const barWidth = await zoomToBarWidth(page, 160);
        // Track 2's clip starts at bar 3, clear of the header grip at tick 0.
        const clip = clips(page).nth(1);
        const before = (await flatClips(page)).find((item) => item.id === 't1.c0')!;

        await dragClipEdge(page, clip, 'start', Math.round(barWidth) + 6);

        const after = (await flatClips(page)).find((item) => item.id === 't1.c0')!;
        const startDelta = after.startTick - before.startTick;
        const sourceDelta = (after.sourceStart ?? 0) - (before.sourceStart ?? 0);
        expect(startDelta).toBeGreaterThan(0);
        expect(sourceDelta).toBe(startDelta);
        expect(before.lengthTick - after.lengthTick).toBe(startDelta);
    });

    test('T8b — a clip of notes is as long as it is pulled, and its edge shows that it can be', async ({ page }) => {
        await openCorePaperSketch(page);
        await setGridUnit(page, 'bar');
        const barWidth = await zoomToBarWidth(page, 40);
        // Its clip ends clear of the window's edge, where a drag would scroll.
        const before = (await flatClips(page)).find((item) => item.id === 't2.c0')!;
        const clip = page.locator(`[data-clip-id="${before.id}"]`);
        const edge = clip.locator('.arrangement-clip__edge.is-right');
        await edge.hover();
        expect(await edge.evaluate((element) => getComputedStyle(element).cursor)).toBe('ew-resize');
        await expect.poll(() => edge.evaluate((element) => Number(getComputedStyle(element, '::after').opacity))).toBe(1);

        await dragClipEdge(page, clip, 'end', Math.round(barWidth));

        const after = (await flatClips(page)).find((item) => item.id === before.id)!;
        const { ticksPerBar } = await fieldMetrics(page);
        expect(after.lengthTick - before.lengthTick).toBe(ticksPerBar);
        expect(after.startTick).toBe(before.startTick);
        expect(after.sourceStart ?? 0).toBe(before.sourceStart ?? 0);
    });

    test('T9 — Slip (BC-19)', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 5);
        const before = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;

        await dragClip(page, clips(page).first(), 45, 0, { modifiers: ['Control', 'Shift'] });

        const after = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;
        expect(after.sourceStart ?? 0).not.toBe(before.sourceStart ?? 0);
        expect(after.startTick).toBe(before.startTick);
        expect(after.lengthTick).toBe(before.lengthTick);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3.2 — the field, the ruler and the locations
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §3.2 — field, ruler, locations (core)', () => {
    test('T10 — Loop brace creation', async ({ page }) => {
        await openCorePaperSketch(page);
        const metrics = await fieldMetrics(page);
        const braces = (await page.locator('.arrangement-braces-row').boundingBox())!;
        const y = braces.y + braces.height / 2;
        const fromTick = 2 * metrics.ticksPerBar;
        const toTick = 6 * metrics.ticksPerBar;

        await dragBy(page, { x: tickToX(metrics, fromTick), y }, tickToX(metrics, toTick) - tickToX(metrics, fromTick), 0, { steps: 14 });

        const loop = (await locationsOf(page)).find((location) => location.kind === 'loop');
        expect(loop, 'the brace row must be able to CREATE a loop range').toBeTruthy();
        expect(loop!.startTick).toBe(fromTick);
        expect(loop!.endTick).toBe(toTick);

        // The wash spans exactly the same ticks, so the eye and the model agree.
        // Re-measure: geometry asserted against geometry must be measured at the
        // same instant, never against metrics captured before a paint.
        const wash = page.locator('.arrangement-loop-wash');
        await expect(wash).toBeVisible();
        const now = await fieldMetrics(page);
        const washBox = (await wash.boundingBox())!;
        expect(Math.abs(washBox.x - tickToX(now, fromTick))).toBeLessThanOrEqual(1.5);
        expect(Math.abs(washBox.width - (toTick - fromTick) * now.pxPerTick)).toBeLessThanOrEqual(1.5);
    });

    test('T11 — Marker lifecycle', async ({ page }) => {
        await openCorePaperSketch(page);
        const chipLabel = page.locator('.arrangement-section-chip .arrangement-section-chip__label').first();
        const label = (await chipLabel.boundingBox())!;

        // CREATE. Alt is required: a section chip's label fills the chip, so on
        // Paper Sketch (sections on every bar) there is no bare row to press.
        const marksBefore = await page.locator('.arrangement-section-chip--mark').count();
        await page.keyboard.down('Alt');
        await page.mouse.dblclick(label.x + label.width / 2, label.y + label.height / 2);
        await page.keyboard.up('Alt');
        await expect(page.locator('.arrangement-section-chip--mark')).toHaveCount(marksBefore + 1);
        const afterCreate = await historyLength(page);

        // RENAME.
        const rename = page.locator('input.arrangement-section-chip');
        if (await rename.count()) {
            await rename.fill('Chorus');
            await page.keyboard.press('Enter');
        } else {
            await page.locator('.arrangement-section-chip--mark .arrangement-section-chip__label').first().dblclick();
            await page.locator('input.arrangement-section-chip').fill('Chorus');
            await page.keyboard.press('Enter');
        }
        await expect.poll(async () => (await locationsOf(page)).some((location) => location.name === 'Chorus')).toBe(true);
        expect(await historyLength(page), 'rename is its own undo step').toBe(afterCreate + 1);

        // MOVE.
        const mark = page.locator('.arrangement-section-chip--mark').first();
        const markBox = (await mark.boundingBox())!;
        const tickBefore = (await locationsOf(page)).find((location) => location.name === 'Chorus')!.startTick;
        await dragBy(page, { x: markBox.x + markBox.width / 2, y: markBox.y + markBox.height / 2 }, 90);
        await expect.poll(async () => (await locationsOf(page)).find((location) => location.name === 'Chorus')!.startTick).not.toBe(tickBefore);

        // SELECT, then DELETE.
        await mark.click();
        await expect.poll(async () => (await selectionOf(page)).sectionIds.length).toBe(1);
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await locationsOf(page)).some((location) => location.name === 'Chorus')).toBe(false);

        const kinds = (await verbLogOf(page)).map((entry) => entry.verb.kind);
        const wanted = ['addLocation', 'setLocationName', 'moveLocation', 'removeLocation'];
        const seen = kinds.filter((kind) => wanted.includes(kind));
        expect(wanted.every((kind) => seen.includes(kind))).toBe(true);
        expect(seen.indexOf('addLocation')).toBeLessThan(seen.indexOf('setLocationName'));
        expect(seen.indexOf('setLocationName')).toBeLessThan(seen.indexOf('moveLocation'));
        expect(seen.indexOf('moveLocation')).toBeLessThan(seen.indexOf('removeLocation'));
    });

    test('T12 — Empty-lane drag selects time', async ({ page }) => {
        await openCorePaperSketch(page);
        const lane = (await lanes(page).nth(2).boundingBox())!;

        await dragBy(page, { x: lane.x + 40, y: lane.y + lane.height / 2 }, 220);

        const selection = await selectionOf(page);
        expect(selection.timeRange, 'an empty-lane drag is a TIME range').not.toBeNull();
        expect(selection.clipIds).toEqual([]);
        await expect(page.locator('.arrangement-range-selection')).toBeVisible();
    });

    test('T13 — Alt+drag on empty = marquee', async ({ page }) => {
        await openCorePaperSketch(page);
        const metrics = await fieldMetrics(page);
        const lane1 = (await lanes(page).nth(1).boundingBox())!;
        const lane2 = (await lanes(page).nth(2).boundingBox())!;
        // Press in the genuinely empty right half of the Lead lane and sweep
        // back over the two clips that live under it.
        const from = { x: tickToX(metrics, 58_000), y: lane2.y + lane2.height / 2 };
        const to = { x: tickToX(metrics, 12_000), y: lane1.y + lane1.height / 2 };

        await dragBy(page, from, to.x - from.x, to.y - from.y, { modifiers: ['Alt'], steps: 14 });

        const selection = await selectionOf(page);
        expect(selection.clipIds.length).toBe(2);
        expect(selection.timeRange).toBeNull();
    });

    test('T14 — Draw a clip', async ({ page }) => {
        await openCorePaperSketch(page);
        await focusArrangement(page);
        await page.keyboard.press('b');
        const metrics = await fieldMetrics(page);
        const lane = (await lanes(page).nth(2).boundingBox())!;
        const before = await clipCount(page);
        const sourcesBefore = Object.keys(((await snapshot(page)) as { sources?: object }).sources ?? {}).length;

        const x = tickToX(metrics, 58_000);
        // To the left: the window ends one bar further on, and Firefox's test mouse stops there.
        await dragBy(page, { x, y: lane.y + lane.height / 2 }, -Math.round(metrics.pxPerBar), 0, { steps: 10 });

        await expect.poll(() => clipCount(page)).toBe(before + 1);
        expect(Object.keys(((await snapshot(page)) as { sources?: object }).sources ?? {}).length).toBe(sourcesBefore + 1);

        await focusArrangement(page);
        await page.keyboard.press('Control+z');
        await expect.poll(() => clipCount(page)).toBe(before);
        expect(Object.keys(((await snapshot(page)) as { sources?: object }).sources ?? {}).length, 'one undo removes BOTH the clip and its minted source').toBe(sourcesBefore);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §5 — the selection model
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §5 — selection (core)', () => {
    test('T15 — Selection exclusivity (BC-23)', async ({ page }) => {
        await openCorePaperSketch(page);
        const lane = (await lanes(page).nth(2).boundingBox())!;
        await dragBy(page, { x: lane.x + 40, y: lane.y + lane.height / 2 }, 220);
        expect((await selectionOf(page)).timeRange).not.toBeNull();

        await clips(page).first().click({ position: { x: 40, y: 34 } });

        const selection = await selectionOf(page);
        expect(selection.timeRange).toBeNull();
        expect(selection.clipIds.length).toBe(1);
    });

    test('T16 — Delete preserves the clipboard (BC-27)', async ({ page }) => {
        await openCorePaperSketch(page);
        const copied = (await flatClips(page)).find((clip) => clip.id === 't2.c0')!;

        await clips(page).nth(2).click({ position: { x: 30, y: 34 } });
        await focusArrangement(page);
        await page.keyboard.press('Control+c');
        await clips(page).nth(1).click({ position: { x: 30, y: 34 } });
        await page.keyboard.press('Delete');
        await expect.poll(async () => (await flatClips(page)).some((clip) => clip.id === 't1.c0')).toBe(false);
        await page.keyboard.press('Control+v');

        await expect.poll(async () => (await flatClips(page)).filter((clip) => clip.sourceId === copied.sourceId).length)
            .toBeGreaterThan(1);
        const pasted = (await flatClips(page)).filter((clip) => clip.sourceId === copied.sourceId && clip.id !== copied.id);
        expect(pasted.length, 'Delete must not have replaced the copied clip in the cut buffer').toBe(1);
        expect(pasted[0]!.lengthTick).toBe(copied.lengthTick);
    });

    test('T17 — Range delete keeps outside material (BC-25)', async ({ page }) => {
        await openCorePaperSketch(page);
        const metrics = await fieldMetrics(page);
        const lane1 = (await lanes(page).nth(1).boundingBox())!;
        const lane2 = (await lanes(page).nth(2).boundingBox())!;
        const untouched = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;
        const fromTick = 2 * metrics.ticksPerBar;
        const toTick = 5 * metrics.ticksPerBar;

        // Press on the empty Lead lane, sweep up into the Bass lane: two tracks.
        await dragBy(
            page,
            { x: tickToX(metrics, fromTick), y: lane2.y + lane2.height / 2 },
            tickToX(metrics, toTick) - tickToX(metrics, fromTick),
            lane1.y + lane1.height / 2 - (lane2.y + lane2.height / 2),
            { steps: 12 },
        );
        const range = (await selectionOf(page)).timeRange;
        expect(range).not.toBeNull();
        expect(range!.trackIds.length).toBe(2);

        await focusArrangement(page);
        await page.keyboard.press('Delete');

        const after = await flatClips(page);
        expect(after.find((clip) => clip.id === untouched.id), 'a track outside the range keeps its clip').toEqual(untouched);
        const bass = after.filter((clip) => clip.trackId === 't1');
        expect(bass.length, 'a clip crossing the range is trimmed, not removed').toBeGreaterThan(0);
        for (const clip of bass) {
            expect(clip.startTick >= range!.toTick || clip.startTick + clip.lengthTick <= range!.fromTick).toBe(true);
        }
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §4 — the keyboard
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §4 — keyboard (core)', () => {
    test('T18 — Space plays from inside a clip', async ({ page }) => {
        await openCorePaperSketch(page);
        await goInsideClip(page, clips(page).first());
        await focusNotes(page);
        await page.keyboard.press('Space');

        await expect.poll(() => isRolling(page), { timeout: 10_000 }).toBe(true);
    });

    test('T19 — Level grammar', async ({ page }) => {
        await openCorePaperSketch(page);
        expect(await visibleSurface(page)).toBe('arrangement');

        // `E` goes into the chosen clip. It is still the timeline: the notes are where the clip was.
        const clip = clips(page).first();
        await clip.click({ position: { x: 40, y: 34 } });
        await focusArrangement(page);
        const before = await fieldMetrics(page);
        await goInsideClip(page, clip, () => page.keyboard.press('e'));
        expect(await visibleSurface(page)).toBe('arrangement');

        // `Q` goes out one level, to the very view one came from, and once more to the canvas.
        await focusNotes(page);
        await page.keyboard.press('q');
        await expect(page.locator('.piano-roll')).toHaveCount(0);
        await settleField(page);
        expect(await fieldMetrics(page)).toEqual(before);
        await focusArrangement(page);
        await page.keyboard.press('q');
        await expect.poll(() => visibleSurface(page)).toBe('canvas');
    });

    test('T19b — a track is its lane, and no card on the canvas', async ({ page }) => {
        // On the core the song is the timeline beside the patch. The node a
        // track plays through (`timeline.track`) is shown there and nowhere else.
        await openCorePaperSketch(page);
        await showCanvas(page);
        const tracks = (await askEngine(page, 'patch')).map((l) => /\bnode (\S+) timeline\.track\b/.exec(l)?.[1]).filter(Boolean);
        expect(tracks.length, 'the song has a timeline.track node for each track').toBeGreaterThan(0);
        for (const track of tracks) await expect(page.locator(`[data-canvas-node-root="${track}"]`)).toHaveCount(0);
        await expect(page.locator('.arrangement-track')).toHaveCount(tracks.length);
    });

    test('T20 — Text-field guard', async ({ page }) => {
        await openCorePaperSketch(page);
        await clips(page).first().click({ position: { x: 40, y: 34 } });
        const cursor = await historyLength(page);
        const before = await clipCount(page);

        await page.locator('.arrangement-track__name').first().dblclick();
        const input = page.locator('.arrangement-track__name input');
        await expect(input).toBeVisible();
        await input.press('s');
        await input.press('s');
        await input.press('s');

        expect(await clipCount(page), '`s` in a text field must not split').toBe(before);
        expect(await historyLength(page)).toBe(cursor);
        await input.press('Escape');
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §6 — navigation
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §6 — navigation (core)', () => {
    test('T21 — Ctrl+wheel zooms around the cursor', async ({ page, browserName }) => {
        test.fixme(
            browserName === 'webkit',
            'WebKit: Ctrl+wheel zooms, but the field is not scrolled to keep the tick under the pointer: it moves by exactly '
                + 'pointer x (zoom - 1) = 400 px x (e^0.6 - 1) = 328.85 px on every run (CI, first WebKit run). Either the scroll '
                + "written a frame after the zoom (ArrangementSurface's scheduleViewportWrite) does not land, or the wheel's "
                + 'clientX reads 0 there; not found without a WebKit to run.',
        );
        await openCorePaperSketch(page);
        await zoomIn(page, 3);
        const probeX = 600;
        const tickUnder = async () => {
            const metrics = await fieldMetrics(page);
            return (probeX - metrics.headerRight + metrics.scrollLeft) / metrics.pxPerTick;
        };
        const before = await tickUnder();
        const scaleBefore = (await fieldMetrics(page)).pxPerTick;

        await page.mouse.move(probeX, 400);
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, -300);
        await page.keyboard.up('Control');
        await expect.poll(async () => (await fieldMetrics(page)).pxPerTick).not.toBe(scaleBefore);
        // The scale and the scroll offset land on different frames. Reading
        // between them pairs the new pxPerTick with the old scrollLeft and
        // reports a 329px miss on a surface that anchors to 0.15px.
        await settleField(page);

        const after = await tickUnder();
        const metrics = await fieldMetrics(page);
        expect(Math.abs(after - before) * metrics.pxPerTick, 'the tick under the pointer stays put').toBeLessThanOrEqual(1);
    });

    test('T22 — the wheel goes up and down the keys inside a clip, and changes no note', async ({ page }) => {
        await openCorePaperSketch(page);
        const inside = await goInsideClip(page, clips(page).first());
        await focusNotes(page);
        await page.keyboard.press('Control+a');
        const before = await notesOfClip(page, 't0.c0');
        const highest = () => page.locator('.piano-key').first().getAttribute('data-key').then(Number);
        const from = await highest();

        const at = await emptySquare(inside);
        await page.mouse.move(at.x, at.y);
        await page.mouse.wheel(0, -120);

        await expect.poll(highest).toBeGreaterThan(from);
        expect(await notesOfClip(page, 't0.c0')).toEqual(before);
    });

    test('T23 — Follow-playhead disarms on touch', async ({ page }) => {
        test.setTimeout(90_000);
        await openCorePaperSketch(page);
        // The engine's transport runs at the song's own tempo, slower than the
        // old probe's: zoomed in further, the playhead reaches the edge sooner.
        await zoomIn(page, 8);
        const scrollLeft = () => page.evaluate(() => document.querySelector('.arrangement-scroll')!.scrollLeft);

        await focusArrangement(page);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page), { timeout: 10_000 }).toBe(true);
        await expect.poll(scrollLeft, { timeout: 45_000 }).toBeGreaterThan(0);

        // Press clear of the field's own 28px edge band — a pointer parked in it
        // legitimately auto-scrolls, which would measure the wrong law — and read
        // the origin AFTER the press, so the sample and the gesture are one
        // instant apart rather than one follow-frame apart.
        const metrics = await fieldMetrics(page);
        const box = (await clips(page).first().boundingBox())!;
        const grab = { x: Math.max(box.x + 24, metrics.headerRight + 60), y: box.y + box.height / 2 };
        await page.mouse.move(grab.x, grab.y);
        await page.mouse.down();
        const at = await scrollLeft();
        await page.mouse.move(grab.x + 10, grab.y, { steps: 3 });
        await page.mouse.move(grab.x + 40, grab.y, { steps: 9 });
        await page.waitForTimeout(400);
        const during = await scrollLeft();
        await page.mouse.up();
        expect(during, 'nothing moves under the cursor mid-gesture').toBe(at);

        // The song rolls on, and the view stays where the hand is until `f` asks for the playhead again.
        await page.waitForTimeout(1500);
        expect(await isRolling(page)).toBe(true);
        expect(await scrollLeft(), 'the view stays with the hand').toBe(at);
        await focusArrangement(page);
        await page.keyboard.press('f');
        await expect.poll(scrollLeft, { timeout: 45_000 }).toBeGreaterThan(at);
    });

    test('T24 — Pixel-lock', async ({ page }) => {
        await openCorePaperSketch(page);
        const barTickX = async (bar: number) => page.evaluate((label) => {
            const mark = [...document.querySelectorAll<HTMLElement>('.oj-time-ruler__mark')]
                .find((element) => element.textContent?.trim() === label);
            return mark ? mark.getBoundingClientRect().left : null;
        }, String(bar));

        for (const zoomSteps of [0, 2, 4]) {
            if (zoomSteps) await zoomIn(page, 2);
            const clipLeft = (await clips(page).nth(1).boundingBox())!.x;
            const tick = await barTickX(3);
            expect(tick, 'bar 3 must have a ruler tick').not.toBeNull();
            expect(Math.abs(tick! - clipLeft), `bar 3 tick vs the clip edge that starts on it at zoom step ${zoomSteps}`).toBeLessThanOrEqual(1);
        }
    });

    test('T25 — Virtualization', async ({ page }) => {
        /*
         * The hundred tracks as the engine holds them: the song's 43,402 ops go
         * as a dozen `song ops` requests (see the J8 core spec,
         * e2e/perf/J8-long-set.core.spec.ts), in about 1.5 s. Then each track
         * gets its nodes: 1,101 patch requests (`node`, `wire`), four asked
         * ahead of their answers, the page following an edit's ops once when
         * it settles. Measured, from the fixture to every track bound, Chromium
         * on a 4-core host at load 2 to 3 (3 runs each): 3.1 to 3.3 s; with the
         * main thread slowed 2x 4.6 to 5.5 s, 4x 10.0 to 11.2 s, 6x 13.7 to
         * 17.4 s (before that change 10.5 s and 23 s, and 48 s at 4x). Firefox
         * and WebKit in CI (450d3ae, before it) had not bound them 22 and 26 s
         * after the fixture. So the wait has 60 s, three times what a main
         * thread six times slower than Chromium's here took, and the test
         * 120 s; a wait that runs out says how many tracks were bound.
         */
        test.setTimeout(120_000);
        const errors = collectPageErrors(page);
        await loadCoreFixture(page, 'hundredTracks', { within: 60_000 });
        await page.evaluate(() => {
            const scroll = document.querySelector<HTMLElement>('.arrangement-scroll')!;
            scroll.scrollTop = scroll.scrollHeight / 2;
        });
        await page.waitForTimeout(400);

        const measured = await page.evaluate(() => {
            const scroll = document.querySelector<HTMLElement>('.arrangement-scroll')!;
            const lane = document.querySelector<HTMLElement>('.arrangement-lane');
            const laneHeight = lane ? lane.getBoundingClientRect().height : 72;
            return { mounted: document.querySelectorAll('.arrangement-track').length, viewportLanes: Math.ceil(scroll.clientHeight / laneHeight) };
        });
        expect(measured.mounted).toBeLessThanOrEqual(measured.viewportLanes + 4);
        expect(errors).toEqual([]);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §7 — transport and time
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §7 — transport (core)', () => {
    test('T26 — the end of the last clip is not the end of the timeline', async ({ page }) => {
        const errors = collectPageErrors(page);
        await openCorePaperSketch(page);
        await focusArrangement(page);
        // End puts the playhead where the song ends; the song plays on from there.
        const parked = await playheadDisplay(page);
        await page.keyboard.press('End');
        await expect.poll(() => playheadDisplay(page), { timeout: 5_000 }).not.toBe(parked);
        const end = await playheadDisplay(page);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page), { timeout: 10_000 }).toBe(true);
        const barOf = async () => Number((await playheadDisplay(page)).split('.')[0]);
        await expect.poll(barOf, { timeout: 15_000 }).toBeGreaterThan(Number(end.split('.')[0]) + 1);
        expect(await isRolling(page)).toBe(true);
        await expect(page.locator('.arrangement-notices__chip')).toHaveCount(0);
        expect(errors).toEqual([]);
    });

    test('T27 — Stop returns to where the playhead was put', async ({ page }) => {
        await openCorePaperSketch(page);
        const metrics = await fieldMetrics(page);
        const parked = await playheadDisplay(page);
        const bars = page.locator('.arrangement-bars-row');
        const box = (await page.locator('.arrangement-ruler-viewport').boundingBox())!;
        await page.mouse.click(tickToX(metrics, 4 * metrics.ticksPerBar), box.y + box.height - 6);
        await expect(bars).toBeVisible();
        // On the core the readout is the engine's: the seek lands a block later.
        await expect.poll(() => playheadDisplay(page), { timeout: 5_000 }).not.toBe(parked);
        const origin = await playheadDisplay(page);

        await focusArrangement(page);
        for (const stop of [() => playButton(page).click(), () => page.keyboard.press('Space')]) {
            await page.keyboard.press('Space');
            await expect.poll(() => isRolling(page), { timeout: 10_000 }).toBe(true);
            await expect.poll(() => playheadDisplay(page), { timeout: 10_000 }).not.toBe(origin);
            // While it plays, a quiet line stands where Stop goes back to.
            const back = (await page.locator('.arrangement-origin').boundingBox())!;
            expect(Math.abs(back.x - tickToX(metrics, 4 * metrics.ticksPerBar))).toBeLessThan(2);
            await stop();
            await expect.poll(() => isRolling(page)).toBe(false);
            await expect.poll(() => playheadDisplay(page), { timeout: 10_000 }).toBe(origin);
            await focusArrangement(page);
        }
    });

    /*
     * On the core the tempo on the pill is the patch transport's (`ctl.transport`
     * `bpm`), which plays the song: a scrub is an edit of the engine's patch,
     * not an arrangement verb. The law is the same: one gesture, one step of
     * undo.
     */
    test('T28 — Tempo scrub = one verb', async ({ page }) => {
        await openCorePaperSketch(page);
        const tempo = page.locator('.oj-transport__tempo');
        const box = (await tempo.boundingBox())!;
        const bpmNow = async () => Number(/\bbpm=([\d.]+)/.exec((await askEngine(page, 'transport')).join(' '))?.[1]);
        const before = await bpmNow();

        await dragBy(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 40, 0, { steps: 12 });

        await expect.poll(bpmNow).not.toBe(before);
        const bpm = await bpmNow();
        expect(bpm).toBeGreaterThanOrEqual(20);
        expect(bpm).toBeLessThanOrEqual(300);
        await page.locator('body').click({ position: { x: 5, y: 300 } });
        await page.keyboard.press('Control+z');
        await expect.poll(bpmNow).toBe(before);
    });

    test('T29 — Record arms what it records into', async ({ page }) => {
        await openCorePaperSketch(page);
        const armed = laneHead(page).getByRole('button', { name: /^Disarm/ });
        await expect(armed).toHaveCount(0);
        // What is played is kept anyway, so Record stands there only for a track that was armed for it.
        await expect(page.locator('.oj-transport__record')).toHaveCount(0);
        await laneTool(page, laneHead(page), 'Record into it');
        await expect(page.locator('.oj-transport__record')).toBeVisible();
        await expect(armed).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(page.getByRole('alert')).toHaveCount(0);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §8 — feedback and states
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §8 — feedback (core)', () => {
    test('T30 — Edit while playing holds the sound', async ({ page }) => {
        const errors = collectPageErrors(page);
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        await focusArrangement(page);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page), { timeout: 10_000 }).toBe(true);

        const at = await playheadDisplay(page);
        await dragClip(page, clips(page).first(), 60, 0, { hold: true, dwell: 300 });
        expect(await isRolling(page), 'a held note beats a glitch: the transport does not stop for an edit').toBe(true);
        await releaseDrag(page);

        expect(await isRolling(page)).toBe(true);
        await expect.poll(() => playheadDisplay(page), { timeout: 10_000 }).not.toBe(at);
        expect(errors).toEqual([]);
    });

    test('T31 — Reduced motion', async ({ page }) => {
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await openCorePaperSketch(page);

        const motion = await page.evaluate(() => {
            const running = (element: Element | null) => {
                if (!element) return null;
                const style = getComputedStyle(element);
                return { name: style.animationName, duration: style.animationDuration };
            };
            return {
                play: running(document.querySelector('.oj-transport__play')),
                dot: running(document.querySelector('.oj-transport__record-dot')),
                snap: running(document.querySelector('.arrangement-snap-indicator')),
            };
        });
        expect(motion.play, 'the attention pulse is a static ring under reduced motion').toBeTruthy();
        expect(motion.play!.name === 'none' || motion.play!.duration === '0s').toBe(true);
        if (motion.dot) expect(motion.dot.name === 'none' || motion.dot.duration === '0s').toBe(true);
    });

    test('T32 — An empty timeline is the timeline', async ({ page }) => {
        await bootCore(page);
        const paper = page.getByTestId('empty-timeline').first();
        await expect(paper).toBeVisible();
        // The instrument there is has its lane, on a ruler with 16 bars, and the playhead stands on it.
        await expect(page.locator('.arrangement-track')).toHaveCount(1);
        await expect(page.locator('.arrangement-playhead')).toBeVisible();
        const lane = (await page.locator('.arrangement-track').boundingBox())!;
        const ruler = (await page.locator('.arrangement-ruler-viewport').boundingBox())!;
        const room = (await page.locator('.arrangement-scroll').boundingBox())!;
        const field = { x: ruler.x, width: room.x + room.width - ruler.x };
        const bar = field.width / 16;
        await page.mouse.move(field.x + bar * 2.5, lane.y + 30);
        await page.mouse.down();
        await page.mouse.move(field.x + bar * 4.5, lane.y + 30, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => (await flatClips(page)).length).toBe(1);
        const [clip] = await flatClips(page);
        expect(clip).toMatchObject({ startTick: 2 * 3840, lengthTick: 3 * 3840 });
        // Nothing jumped: the same lane, at the same scale.
        await expect(page.locator('.arrangement-track')).toHaveCount(1);
        const made = (await clips(page).first().boundingBox())!;
        expect(Math.abs(made.x - (field.x + bar * 2))).toBeLessThan(2);
        expect(Math.abs(made.width - bar * 3)).toBeLessThan(3);
    });

    test('T32b — what is played is in the timeline with no Record, and one press keeps it', async ({ page }) => {
        const errors = collectPageErrors(page);
        await bootCore(page, { project: 'example' });
        const ink = page.getByTestId('ink');
        await expect(ink).toHaveCount(0);
        await keyboardOn(page);
        for (const key of ['z', 'c', 'b']) {
            await page.keyboard.down(key);
            await page.waitForTimeout(120);
            await page.keyboard.up(key);
        }
        await expect(ink.locator('i')).toHaveCount(3);
        expect(await clipCount(page).catch(() => 0)).toBe(0);
        await ink.getByRole('button', { name: /^Keep/ }).click();
        await expect.poll(() => clipCount(page)).toBe(1);
        const [clip] = await flatClips(page);
        expect(await notesOfClip(page, clip!.id!)).toHaveLength(3);
        await expect(ink).toHaveCount(0);
        // Taken back, it is gone: what is drawn is heard, and this is not.
        await focusArrangement(page);
        await page.keyboard.press('Control+z');
        await expect.poll(() => clipCount(page)).toBe(0);
        await expect(ink).toHaveCount(0);
        expect(errors).toEqual([]);
    });

    test('T32d — Play plays what was just played', async ({ page }) => {
        const errors = collectPageErrors(page);
        await bootCore(page, { project: 'example' });
        const ink = page.getByTestId('ink');
        await keyboardOn(page);
        for (const key of ['z', 'c', 'b']) {
            await page.keyboard.down(key);
            await page.waitForTimeout(150);
            await page.keyboard.up(key);
        }
        await expect(ink.locator('i')).toHaveCount(3);
        await expect.poll(() => loudness(page)).toBeLessThan(0.001);
        await endPlaying(page);
        await page.keyboard.press('Space');
        await expect(ink).toHaveCount(0);
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
        const [clip] = await flatClips(page);
        expect(await notesOfClip(page, clip!.id!)).toHaveLength(3);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(false);

        // Played again in the same lane it stands behind that, and Play begins with it.
        await page.keyboard.down('v');
        await page.waitForTimeout(150);
        await page.keyboard.up('v');
        await expect(ink.locator('i')).toHaveCount(1);
        await expect.poll(() => loudness(page)).toBeLessThan(0.001);
        await endPlaying(page);
        await page.keyboard.press('Space');
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
        expect(await clipCount(page)).toBe(2);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(false);
        expect(errors).toEqual([]);
    });

    test('T32e — each round of a loop is heard in the next', async ({ page }) => {
        const errors = collectPageErrors(page);
        await bootCore(page, { project: 'example' });
        await keyboardOn(page);
        const strike = async (key: string) => { await page.keyboard.down(key); await page.waitForTimeout(100); await page.keyboard.up(key); };
        await strike('z');
        await page.keyboard.press('Enter');
        // The letters are shortcuts again, and L loops what was kept, which is chosen.
        await page.keyboard.press('Escape');
        await page.keyboard.press('l');
        await keyboardOn(page);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(true);
        await page.waitForTimeout(700);
        await strike('b');
        await expect(page.getByTestId('ink')).toHaveCount(1);
        const [clip] = await flatClips(page);
        // The round is over, and the hand did nothing.
        await expect.poll(async () => (await notesOfClip(page, clip!.id!)).length, { timeout: 5000 }).toBe(2);
        await expect(page.getByTestId('ink')).toHaveCount(0);
        expect(await clipCount(page)).toBe(1);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(false);
        expect(errors).toEqual([]);
    });

    test('T52 — a dial turned while the song plays goes into the song with one press, and the song turns it then', async ({ page }) => {
        const errors = collectPageErrors(page);
        await bootCore(page, { project: 'example' });
        await keyboardOn(page);
        await page.keyboard.down('z');
        await page.waitForTimeout(150);
        await page.keyboard.up('z');
        await page.keyboard.press('Enter');
        await page.keyboard.press('Escape');
        await page.keyboard.press('l');
        const tag = page.getByRole('button', { name: 'Put this movement in the song' });
        const lines = async () => ((await snapshot(page)) as Arrangement).tracks.flatMap((track) => track.automation ?? []);
        // The peak of the synth's envelope: sideways its attack, up and down how loud it is.
        const bead = page.locator('.sound-picture__bead').first();
        const at = async () => { const box = (await bead.boundingBox())!; return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; };
        /** Turn it for as long as a round of the loop, and let go. */
        const turn = async () => {
            const from = await at();
            await page.mouse.move(from.x, from.y);
            await page.mouse.down();
            for (let i = 1; i <= 30; i++) {
                await page.mouse.move(from.x, from.y + 14 * Math.sin(i / 5));
                await page.waitForTimeout(25);
            }
            await page.mouse.up();
        };

        // The song stands still: a dial is only a dial.
        await turn();
        await expect(tag).toHaveCount(0);

        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(true);
        await turn();
        await expect(tag).toBeVisible();
        expect(await lines()).toHaveLength(0);
        // By its place: it swings, and the press must not wait for it to hang still.
        const box = (await tag.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect(tag).toHaveCount(0);
        await expect(page.locator('.arrangement-automation__field')).toBeVisible();
        await expect.poll(async () => (await lines()).map(({ ref }) => ref)).toEqual(['synth.level']);
        // It is heard: the line is the engine's.
        await expect.poll(async () => (await askEngine(page, 'song')).some((line) => / automation\b.*target="synth\.level"/.test(line))).toBe(true);

        // Nobody holds it, and it goes up and down.
        await page.mouse.move(5, 200);
        const heights: number[] = [];
        // As far as the hand went, or nearly, within two rounds of the loop.
        await expect.poll(async () => {
            heights.push((await at()).y);
            return Math.max(...heights) - Math.min(...heights);
        }, { intervals: [60], timeout: 5_000 }).toBeGreaterThan(14);

        // A hand on it writes over the line, in one step.
        const [drawn] = await lines();
        await turn();
        await expect.poll(async () => JSON.stringify((await lines())[0]!.points)).not.toBe(JSON.stringify(drawn!.points));
        await expect(tag).toHaveCount(0);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(false);
        await page.keyboard.press('Control+z');
        await expect.poll(async () => JSON.stringify((await lines())[0]!.points)).toBe(JSON.stringify(drawn!.points));
        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await lines()).length).toBe(0);
        expect(errors).toEqual([]);
    });

    test('T53 — with a keyboard on, L loops the song and Shift is the way to every other shortcut', async ({ page }) => {
        await bootCore(page, { project: 'example' });
        await keyboardOn(page);
        const loop = page.getByRole('button', { name: 'Loop', exact: true });
        await expect(loop).toHaveCount(0);
        await page.keyboard.down('z');
        await page.waitForTimeout(80);
        await page.keyboard.up('z');
        await page.keyboard.press('Enter');
        await expect.poll(() => clipCount(page)).toBe(1);
        await expect(loop).toHaveAttribute('aria-pressed', 'false');
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(true);
        await page.keyboard.press('l');
        await expect(loop).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(async () => (await askEngine(page, 'song')).some((line) => /location\b.*type="loop"/.test(line))).toBe(true);
        // It was no note: nothing is written in the lane.
        await expect(page.getByTestId('ink')).toHaveCount(0);

        // M is a B on this keyboard, and the metronome with Shift, which its hint says.
        const click = page.getByRole('button', { name: /metronome|click/i }).first();
        await page.keyboard.press('Shift+M');
        await expect(click).toHaveAttribute('aria-pressed', 'true');
        await expect(page.getByTestId('ink')).toHaveCount(0);
        await page.keyboard.press('Shift+M');
        await expect(click).toHaveAttribute('aria-pressed', 'false');
        await page.keyboard.press('l');
        await expect(loop).toHaveAttribute('aria-pressed', 'false');
    });

    test('T54 — a fader of a MiniLab turned while the song plays goes into the song, and has the dial back while a hand moves it', async ({ page }) => {
        const errors = collectPageErrors(page);
        await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
        const device = new VirtualMidiInput(page);
        const FADER = 82;
        await bootCore(page, { project: 'example' });
        // It takes the keyboard's place at its first key, and its first fader the synth's loudness.
        await expect(async () => {
            await device.note(60, 100, 60);
            expect((await askEngine(page, 'patch')).some((line) => /wire \S+\.f1 -> synth\.level/.test(line))).toBe(true);
        }).toPass({ timeout: 8_000 });

        const tag = page.getByRole('button', { name: 'Put this movement in the song' });
        const lines = async () => ((await snapshot(page)) as Arrangement).tracks.flatMap((track) => track.automation ?? []);
        const peak = page.locator('.sound-picture__bead').first();
        // In parts of the picture, which is as large as the canvas is near.
        const picture = page.locator('.sound-picture').first();
        const height = async () => { const [box, whole] = [(await peak.boundingBox())!, (await picture.boundingBox())!]; return (box.y + box.height / 2 - whole.y) / whole.height; };

        // The song stands still: a fader only plays.
        await device.turn(FADER, 40, 60, 100);
        await expect(tag).toHaveCount(0);

        await endPlaying(page);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(true);
        await device.turn(FADER, 60, 120);
        await device.turn(FADER, 120, 20);
        await expect(tag).toBeVisible();
        expect(await lines()).toHaveLength(0);
        const box = (await tag.boundingBox())!;
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await expect.poll(async () => (await lines()).map(({ ref }) => ref)).toEqual(['synth.level']);
        await expect.poll(async () => (await askEngine(page, 'song')).some((line) => / automation\b.*target="synth\.level"/.test(line))).toBe(true);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(false);

        // From the start again the song turns the dial, with the fader lying where it was left.
        await page.keyboard.press('Home');
        // Where it stands before is seen first: the movement is short, and may be over soon after Play is pressed.
        let start = Number.NaN;
        await expect.poll(async () => {
            const was = start;
            start = await height();
            return start === was;
        }, { intervals: [300] }).toBe(true);
        await page.keyboard.press('Space');
        await expect.poll(async () => Math.abs(await height() - start), { intervals: [60], timeout: 5_000 }).toBeGreaterThan(0.1);

        // A hand on the fader writes over the line, in one step.
        const [drawn] = await lines();
        await device.turn(FADER, 100, 60, 300);
        await expect.poll(async () => JSON.stringify((await lines())[0]!.points)).not.toBe(JSON.stringify(drawn!.points));
        await expect(tag).toHaveCount(0);
        await page.keyboard.press('Space');
        await expect.poll(() => isRolling(page)).toBe(false);
        await page.keyboard.press('Control+z');
        await expect.poll(async () => JSON.stringify((await lines())[0]!.points)).toBe(JSON.stringify(drawn!.points));
        expect(errors).toEqual([]);
    });

    test('T32c — what is played goes behind what is there, and is seen there, played and kept', async ({ page }) => {
        const strike = async (key: string) => { await page.keyboard.down(key); await page.waitForTimeout(80); await page.keyboard.up(key); };
        await bootCore(page, { project: 'example' });
        const ink = page.getByTestId('ink');
        await keyboardOn(page);
        await strike('z');
        await ink.getByRole('button', { name: /^Keep/ }).click();
        // The lane is full for longer than the view shows.
        const bars = 24;
        await clips(page).first().click();
        for (let made = 1; made < bars; made++) {
            await page.keyboard.press('Control+d');
            await expect.poll(() => clipCount(page)).toBe(made + 1);
        }
        await focusArrangement(page);
        await page.keyboard.press('Home');
        await expect(clips(page).first()).toBeInViewport();

        await keyboardOn(page);
        await strike('c');
        await expect(ink).toBeInViewport();
        await page.keyboard.press('Home');
        await expect(ink).not.toBeInViewport();
        await page.keyboard.press('Enter');
        await expect.poll(() => clipCount(page)).toBe(bars + 1);
        const { id, startTick } = (await flatClips(page)).at(-1)!;
        expect(startTick).toBe(bars * 3840);
        await expect(page.locator(`[data-clip-id="${id}"]`)).toBeInViewport();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §9 — inside a clip
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §9 — inside a clip (core)', () => {
    test('T33 — a note copied onto itself ends where its copy begins, in one step (BC-30 / BC-34)', async ({ page }) => {
        await openCorePaperSketch(page);
        const inside = await goInsideClip(page, clips(page).first());
        const before = await notesOfClip(page, 't0.c0');
        const cursor = await historyLength(page);
        const first = before[0]!;
        const at = (await inside.locator(`.piano-roll-note[data-note-id="${first.id}"]`).boundingBox())!;

        // `Alt` copies, `Ctrl` is free of the grid.
        await dragBy(page, { x: at.x + at.width / 2, y: at.y + at.height / 2 }, at.width / 2, 0, { modifiers: ['Alt', 'Control'] });

        await expect.poll(() => historyLength(page)).toBe(cursor + 1);
        const after = await notesOfClip(page, 't0.c0');
        const drawn = after.filter((note) => !before.some((old) => old.id === note.id));
        expect(drawn, 'there is one more note').toHaveLength(1);
        expect(drawn[0]!.tick, 'it begins inside the first one').toBeGreaterThan(first.tick);
        expect(drawn[0]!.tick).toBeLessThan(first.tick + first.durTick);
        const kept = after.find((note) => note.id === first.id)!;
        expect(kept.tick, 'the first one begins where it did').toBe(first.tick);
        expect(kept.tick + kept.durTick, 'and ends where the copy starts').toBe(drawn[0]!.tick);

        await page.keyboard.press('Control+z');
        await expect.poll(async () => JSON.stringify(await notesOfClip(page, 't0.c0'))).toBe(JSON.stringify(before));
    });

    test('T34 — Multi-note move is one clamped delta (BC-31)', async ({ page }) => {
        /*
         * The stroke is ~1500px long (rows are 22px, the lowest note is 57), so
         * on a 720px page it ended ~1400px below the window. Chromium still
         * delivers those moves; Firefox under Playwright does not deliver them
         * as they were sent (it moved the selection 33 rows UP, on every try).
         * A page tall enough for the whole stroke keeps every point on it.
         */
        await page.setViewportSize({ width: 1280, height: 2400 });
        await openCorePaperSketch(page);
        const inside = await goInsideClip(page, clips(page).first());
        await focusNotes(page);
        await page.keyboard.press('Control+a');
        const before = await notesOfClip(page, 't0.c0');
        const intervals = before.map((note) => note.pitch - before[0]!.pitch);

        // Drag the whole selection a full octave below the bottom of the pitch range, in rows of the roll.
        const lowest = [...before].sort((a, b) => a.pitch - b.pitch)[0]!;
        const handle = inside.locator(`.piano-roll-note[data-note-id="${lowest.id}"]`);
        const box = (await handle.boundingBox())!;
        const rowHeight = (await inside.locator('.piano-roll__row').first().boundingBox())!.height;
        expect(rowHeight).toBeGreaterThan(0);
        const stroke = (lowest.pitch - PITCH_FLOOR + 12) * rowHeight;
        expect(box.y + box.height / 2 + stroke, 'the whole stroke stays on the page').toBeLessThan(page.viewportSize()!.height);
        await dragBy(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 0, stroke, { steps: 16 });

        // The drag reaches past the bottom: the whole selection moves down one shared delta, until its lowest note is on the floor.
        await expect.poll(async () => Math.min(...(await notesOfClip(page, 't0.c0')).map((note) => note.pitch)), { message: 'the lowest note reaches the bottom of the pitch range' }).toBe(PITCH_FLOOR);
        const after = await notesOfClip(page, 't0.c0');
        const orderedAfter = before.map((note) => after.find((item) => item.id === note.id)!);
        expect(orderedAfter.every(Boolean)).toBe(true);
        const delta = PITCH_FLOOR - lowest.pitch;
        expect(delta, 'the selection moved').toBeLessThan(0);
        expect(orderedAfter.map((note) => note.pitch), 'every note moves by the one clamped delta').toEqual(before.map((note) => note.pitch + delta));
        expect(orderedAfter.map((note) => note.pitch - orderedAfter[0]!.pitch), 'every interval survives one clamped delta').toEqual(intervals);
    });

    test('T35 — Velocity / transpose reject wholly (BC-33 / BC-35)', async ({ page }) => {
        await openCorePaperSketch(page);
        await goInsideClip(page, clips(page).first());
        await focusNotes(page);
        await page.keyboard.press('Control+a');

        /*
         * Each press asks for one step of the whole selection: done in full when
         * every value stays in 0–127, refused in full when one would leave it
         * (BC-33, BC-35). The expected values are worked out per press, so a
         * press that does nothing fails where it should have moved them, and
         * the loop must see both.
         */
        const stepAll = async (key: string, read: (note: { vel?: number; pitch: number }) => number, step: number, label: string) => {
            const seen = { moved: 0, refused: 0 };
            for (let press = 0; press < 16; press += 1) {
                const before = (await notesOfClip(page, 't0.c0')).map(read);
                const asked = before.map((value) => value + step);
                const expected = asked.every((value) => value >= 0 && value <= 127) ? asked : before;
                seen[expected === asked ? 'moved' : 'refused'] += 1;
                await page.keyboard.press(key);
                await expect.poll(async () => (await notesOfClip(page, 't0.c0')).map(read), { message: `${label}, press ${press + 1}` }).toEqual(expected);
            }
            expect(seen.moved, `${label}: some presses move every note`).toBeGreaterThan(0);
            expect(seen.refused, `${label}: the presses past the range are refused`).toBeGreaterThan(0);
        };
        // Velocity, all the way past 127, ten at a time (a note with none is 64).
        await stepAll('Control+ArrowUp', (note) => note.vel ?? 64, 10, 'velocity is all-or-nothing');
        // Transpose by octaves, all the way past pitch 127.
        await stepAll('Alt+ArrowUp', (note) => note.pitch, 12, 'transpose is all-or-nothing');
    });

    test('T36 — Quantize (BC-37)', async ({ page }) => {
        await openCorePaperSketch(page);
        const inside = await goInsideClip(page, clips(page).first());

        // The magnet off, and a note drawn beside the grid.
        await focusNotes(page);
        await page.keyboard.press('Alt+g');
        await expect(page.locator('.arrangement-corner [data-mark="snap"]')).toBeVisible();
        const count = (await notesOfClip(page, 't0.c0')).length;
        const at = await emptySquare(inside);
        await page.mouse.dblclick(at.x, at.y);
        await expect.poll(async () => (await notesOfClip(page, 't0.c0')).length).toBe(count + 1);

        await page.keyboard.press('Control+a');
        const before = await notesOfClip(page, 't0.c0');
        const cursor = await historyLength(page);
        await page.keyboard.press('Control+q');

        await expect.poll(() => historyLength(page)).toBe(cursor + 1);
        const after = await notesOfClip(page, 't0.c0');
        expect(after.length).toBe(before.length);
        const grid = 240; // what notes are put on when the grid follows the zoom
        expect(after.every((note) => note.tick % grid === 0), 'every onset lands on the grid').toBe(true);

        await page.keyboard.press('Control+z');
        await expect.poll(async () => JSON.stringify(await notesOfClip(page, 't0.c0'))).toBe(JSON.stringify(before));
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §10 / §2 — parity, replay, contrast, tokens, ladder
//
// These five are named in §11 but are NOT e2e items: they are gates over pure
// functions, CSS files and one existing journey. Duplicating them here would
// fork the gate — the covenant's "extend, never fork a parallel version".
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E §10/§2 — gates owned elsewhere (core)', () => {
    test.skip('T37 — Agent parity', async () => {
        // Owner: src/ai/__tests__/piToolParity.test.ts — asserts every advertised
        // gesture has a matching EDIT_OPS / verb payload. Run with `bun run test`.
    });

    test.skip('T38 — Verb replay convergence', async () => {
        // Owner: e2e/journeys/J3-editors-hour.spec.ts, which replays verbLog()
        // onto the fixture and compares byte-for-byte. §11 itself says
        // "already asserted; keep as the regression gate".
    });

    test.skip('T40 — Contrast floors', async () => {
        // Owner: src/components/Arrangement/__tests__/contrast.test.ts (light AND
        // dark, token-resolved). A screenshot-based copy here would measure the
        // same numbers less precisely.
    });

    test.skip('T41 — Token purity', async () => {
        // Owner: src/components/Arrangement/__tests__/tokenLiteralGate.test.ts.
    });

    test.skip('T42 — Ruler ladder', async () => {
        // Owner: src/song/__tests__/rulerMarks.test.ts (getGridLadder strides) and
        // src/components/Arrangement/__tests__/rulerStack.test.tsx.
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// §3 / §2 / §1 — touch, teardown, nested transactions
// ─────────────────────────────────────────────────────────────────────────────

test.describe('W6-E2E — touch parity (core)', () => {
    test.use({ hasTouch: true });

    /**
     * A finger moves a clip, and moving it does not scroll the field.
     *
     * Nothing in the timeline field used to declare `touch-action`, so
     * `.arrangement-clip` computed `auto` inside `.arrangement-scroll`
     * (`overflow: auto`) and the moment a touch drag crossed Chromium's slop the
     * compositor claimed it as a scroll: pointerdown → `is-dragging` →
     * pointercancel → the app correctly restored the pre-gesture document and
     * the clip never moved (finding F3). W6-T declared spec §3's split —
     * `touch-action: none` on every grab target, `pan-x pan-y` on the scroller,
     * and deliberately nothing on the lane, so empty ground still pans by touch.
     * The declarations are pinned in
     * `src/components/Arrangement/__tests__/touchAction.test.ts`.
     */
    test('T39 — Touch parity', async ({ page, browserName }) => {
        test.skip(browserName !== 'chromium', 'the touch stream goes through CDP, which only Chromium has');
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const scrollTop = () => page.evaluate(() => document.querySelector('.arrangement-scroll')!.scrollTop);
        const before = (await flatClips(page)).find((clip) => clip.id === 't0.c0')!;
        const beforeScroll = await scrollTop();
        const from = await clipGrabPoint(page, clips(page).first());

        // Playwright's `touchscreen` only taps, so the stream goes through CDP —
        // which produces the same real PointerEvents a finger does.
        const cdp = await page.context().newCDPSession(page);
        const touch = (type: string, x: number, y: number) => cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1, radiusX: 6, radiusY: 6, force: 1 }],
        } as never);
        await touch('touchStart', from.x, from.y);
        for (let step = 1; step <= 10; step += 1) await touch('touchMove', from.x + step * 8, from.y);
        await touch('touchEnd', from.x + 80, from.y);

        await expect.poll(async () => (await flatClips(page)).find((clip) => clip.id === 't0.c0')!.startTick).not.toBe(before.startTick);
        expect(await scrollTop(), 'a clip drag must not scroll the field under the finger').toBe(beforeScroll);
    });
});

test.describe('W6-E2E §1/§2 — teardown and transactions (core)', () => {
    test('T43 — Surface teardown', async ({ page }) => {
        await openCorePaperSketch(page);
        const arrangement = page.locator('[data-surface-root="arrangement"]');

        await showCanvas(page);

        await expect(arrangement).toBeHidden();
        await expect(arrangement).toHaveAttribute('inert');
        await expect(page.locator('[data-surface-root="canvas"]')).toBeVisible();
        await expect(page.locator('[data-surface-root="canvas"]')).not.toHaveAttribute('inert');
    });

    test('T44 — Gesture transaction (BC-01)', async ({ page, browserName }) => {
        test.skip(browserName !== 'chromium', 'the touch stream goes through CDP, which only Chromium has');
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const head = laneHead(page);
        const before = await documentJson(page);
        const cursor = await historyLength(page);
        const headBox = (await head.boundingBox())!;

        // Outer gesture: the mouse holds a clip. Inner gesture: a real second
        // pointer (touch, through CDP) pulls a level while the clip is held.
        await dragClip(page, clips(page).first(), 60, 0, { hold: true, dwell: 150 });
        const cdp = await page.context().newCDPSession(page);
        const touch = (type: string, x: number) => cdp.send('Input.dispatchTouchEvent', {
            type,
            touchPoints: type === 'touchEnd' ? [] : [{ x, y: headBox.y + headBox.height * 0.7, id: 2, radiusX: 6, radiusY: 6, force: 1 }],
        } as never);
        await touch('touchStart', headBox.x + 100);
        await touch('touchMove', headBox.x + 80);
        await touch('touchMove', headBox.x + 60);
        await touch('touchEnd', headBox.x + 60);

        // Abort the whole nest.
        await page.keyboard.press('Escape');
        await releaseDrag(page);

        expect(await historyLength(page), 'the abort leaves the cursor where it was').toBe(cursor);
        await expect.poll(() => documentJson(page)).toBe(before);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// W6 extras — the redesign behaviours the orchestrator named that §11's table
// does not number: the overlay pane, edge auto-scroll, the two view-state
// handles, inside a clip, and the agent queue.
// ─────────────────────────────────────────────────────────────────────────────

/*
 * Erase and Knife: the same keys for clips and for notes. Each obeys the §1
 * law: one gesture, one Ctrl+Z.
 */
test.describe('W6-E2E §3 — Erase and Knife (U11) (core)', () => {
    /** The timeline's tools are keys: X erases, K cuts, V is the hand again. */
    async function armSongTool(page: Page, key: 'x' | 'k'): Promise<void> {
        await focusArrangement(page);
        await page.keyboard.press(key);
    }

    test('T45 — Erase deletes the clip it is clicked on, in one undo', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const before = await documentJson(page);
        const count = await clipCount(page);
        const cursor = await historyLength(page);

        await armSongTool(page, 'x');
        const point = await clipGrabPoint(page, clips(page).first(), 40);
        await page.mouse.click(point.x, point.y);

        await expect.poll(() => clipCount(page)).toBe(count - 1);
        await expect.poll(() => historyLength(page)).toBe(cursor + 1);

        await focusArrangement(page);
        await page.keyboard.press('Control+z');
        await expect.poll(() => documentJson(page)).toBe(before);
    });

    test('T46 — Knife splits the clip at the pointer, in one undo', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        await setGridUnit(page, 'bar');
        const before = await flatClips(page);
        const count = await clipCount(page);
        const cursor = await historyLength(page);

        const cut = before[0]!;
        await armSongTool(page, 'k');
        const point = await clipGrabPoint(page, clips(page).first(), 600);
        await page.mouse.click(point.x, point.y);

        await expect.poll(() => clipCount(page)).toBe(count + 1);
        await expect.poll(() => historyLength(page)).toBe(cursor + 1);
        // Two abutting halves ON THAT TRACK, no gap and no overlap, spanning
        // exactly what the one clip spanned. (Sorting every clip in the document
        // by tick would compare clips on different tracks, which abut nothing.)
        const onTrack = (await flatClips(page)).filter((clip) => clip.trackId === cut.trackId).sort((a, b) => a.startTick - b.startTick);
        expect(onTrack).toHaveLength(2);
        expect(onTrack[0]!.startTick).toBe(cut.startTick);
        expect(onTrack[1]!.startTick).toBe(onTrack[0]!.startTick + onTrack[0]!.lengthTick);
        expect(onTrack[0]!.lengthTick + onTrack[1]!.lengthTick).toBe(cut.lengthTick);

        await focusArrangement(page);
        await page.keyboard.press('Control+z');
        // The CLIPS, not `documentJson`: a cut mints two ids, so the document's
        // `idCounter` legitimately moves and never comes back. Ids are minted
        // monotonically on purpose (a re-used id is a far worse bug than a gap),
        // so the undo contract is about the material, not the counter.
        await expect.poll(() => flatClips(page)).toEqual(before);
    });

    test('T47 — Erase deletes the note it is clicked on, in one undo', async ({ page }) => {
        await openCorePaperSketch(page);
        const inside = await goInsideClip(page, clips(page).first());
        const clipId = (await flatClips(page))[0]!.id!;
        const before = await documentJson(page);
        const count = (await notesOfClip(page, clipId)).length;
        const cursor = await historyLength(page);

        await focusNotes(page);
        await page.keyboard.press('x');
        await expect(inside).toHaveAttribute('data-tool', 'erase');
        await inside.locator('.piano-roll-note[data-note-id]').first().click({ position: { x: 2, y: 2 } });

        await expect.poll(() => notesOfClip(page, clipId).then((notes) => notes.length)).toBe(count - 1);
        await expect.poll(() => historyLength(page)).toBe(cursor + 1);

        await page.keyboard.press('Control+z');
        await expect.poll(() => documentJson(page)).toBe(before);
    });

    test('T48 — Knife splits the note at the pointer, in one undo', async ({ page }) => {
        await openCorePaperSketch(page);
        const inside = await goInsideClip(page, clips(page).first());
        const clipId = (await flatClips(page))[0]!.id!;
        const before = await notesOfClip(page, clipId);
        const cursor = await historyLength(page);

        await focusNotes(page);
        await page.keyboard.press('k');
        await expect(inside).toHaveAttribute('data-tool', 'knife');
        const box = (await inside.locator('.piano-roll-note[data-note-id]').first().boundingBox())!;
        // `Ctrl` is held on the keyboard: the tool cuts on the press, which a click's own `modifiers` do not reach.
        await page.keyboard.down('Control');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
        await page.keyboard.up('Control');

        await expect.poll(() => notesOfClip(page, clipId).then((notes) => notes.length)).toBe(before.length + 1);
        await expect.poll(() => historyLength(page)).toBe(cursor + 1);

        await page.keyboard.press('Control+z');
        await expect.poll(() => notesOfClip(page, clipId)).toEqual(before);
    });

    test('T50 — inside a clip every key it uses is in sight, and its notes stand on the song\'s own ruler', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const inside = await goInsideClip(page, clips(page).first());
        const clip = (await flatClips(page))[0]!;

        const hidden = await inside.evaluate((root) => {
            const view = root.closest('.arrangement-scroll')!.getBoundingClientRect();
            return [...root.querySelectorAll('.piano-roll-note[data-note-id]')].map((note) => note.getBoundingClientRect()).filter((note) => note.top < view.top || note.bottom > view.bottom).length;
        });
        expect(hidden, 'no note is above or below what one sees').toBe(0);

        // One ruler, one playhead: a bar pressed there is where the playhead crosses the notes.
        const metrics = await fieldMetrics(page);
        const ruler = page.locator('.arrangement-ruler-viewport');
        const rulerBox = (await ruler.boundingBox())!;
        const bar = clip.startTick + 2 * metrics.ticksPerBar;
        await ruler.click({ position: { x: tickToX(metrics, bar) - rulerBox.x, y: rulerBox.height - 4 } });
        await expect.poll(async () => Math.abs((await page.locator('.arrangement-playhead').boundingBox())!.x - tickToX(metrics, bar))).toBeLessThanOrEqual(8);
        const box = (await inside.boundingBox())!;
        expect(Math.abs(box.x - tickToX(metrics, clip.startTick)), 'the notes are on the axis of the song').toBeLessThanOrEqual(1);
        expect(Math.abs(box.width - clip.lengthTick * metrics.pxPerTick)).toBeLessThanOrEqual(1);
    });

    test('T51 — out of a clip the song is as it was: the same stretch, the same height', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 3);
        await lowerTimeline(page);
        const before = await fieldMetrics(page);
        const dock = () => page.locator('.arrangement-surface').boundingBox().then((box) => Math.round(box!.height));
        const height = await dock();
        await goInsideClip(page, clips(page).first());
        expect(await dock(), 'the notes get more room').toBeGreaterThan(height);

        await page.keyboard.press('Escape');
        await expect(page.locator('.piano-roll')).toHaveCount(0);
        await expect.poll(dock).toBe(height);
        await settleField(page);
        expect(await fieldMetrics(page)).toEqual(before);
        expect((await selectionOf(page)).clipIds, 'and the clip is the chosen one').toEqual([(await flatClips(page))[0]!.id]);
    });

    test('T49 — the tools have no strip, inside a clip or out of it (HA-22)', async ({ page }) => {
        await openCorePaperSketch(page);
        const strips = () => page.locator('.arrangement-surface [role="group"][aria-label^="Tool"]').count();
        expect(await strips()).toBe(0);
        await goInsideClip(page, clips(page).first());
        expect(await strips()).toBe(0);
    });
});

test.describe('W6-E2E extras — redesign behaviours (core)', () => {
    test('X1 — a cross-track drag ghost never paints on the header or the ruler', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        await page.evaluate(() => { document.querySelector<HTMLElement>('.arrangement-scroll')!.scrollLeft = 420; });
        await page.waitForTimeout(300);

        const clip = clips(page).nth(1);
        const from = await clipGrabPoint(page, clip, 60);
        // Up a lane and back toward the header, but stopping well clear of the
        // 28px edge band so the field's own auto-scroll does not undo the setup.
        await dragBy(page, from, 300 - from.x, -70, { steps: 14, hold: true, dwell: 250 });

        const overlap = await page.evaluate(() => {
            const box = (element: Element | null) => {
                if (!element) return null;
                const rect = element.getBoundingClientRect();
                return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
            };
            const area = (a: ReturnType<typeof box>, b: ReturnType<typeof box>) => (a && b
                ? Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top))
                : 0);
            // getBoundingClientRect reports the border box; an ancestor's
            // `overflow: hidden` never shows up in it. What may not touch the
            // chrome is the ghost INTERSECTED with its clipping pane.
            const clipTo = (a: ReturnType<typeof box>, pane: ReturnType<typeof box>) => (!a ? null : !pane ? a : {
                left: Math.max(a.left, pane.left), top: Math.max(a.top, pane.top),
                right: Math.min(a.right, pane.right), bottom: Math.min(a.bottom, pane.bottom),
            });
            const pane = box(document.querySelector('[data-field-overlay]'));
            const ghost = clipTo(box(document.querySelector('[data-drag-ghost]')), pane);
            const readout = clipTo(box(document.querySelector('.arrangement-drag-readout')), pane);
            const headers = [...document.querySelectorAll('.arrangement-track__header')].map(box).filter(Boolean) as NonNullable<ReturnType<typeof box>>[];
            const column = headers.length
                ? { left: headers[0]!.left, right: headers[0]!.right, top: Math.min(...headers.map((h) => h.top)), bottom: Math.max(...headers.map((h) => h.bottom)) }
                : null;
            const ruler = box(document.querySelector('.arrangement-ruler-shell'));
            return {
                hasGhost: !!document.querySelector('[data-drag-ghost]'),
                ghostOverHeader: Math.round(area(ghost, column)),
                ghostOverRuler: Math.round(area(ghost, ruler)),
                readoutOverHeader: Math.round(area(readout, column)),
                readoutOverRuler: Math.round(area(readout, ruler)),
            };
        });
        await releaseDrag(page);

        expect(overlap.hasGhost).toBe(true);
        expect(overlap.ghostOverHeader).toBe(0);
        expect(overlap.ghostOverRuler).toBe(0);
        expect(overlap.readoutOverHeader).toBe(0);
        expect(overlap.readoutOverRuler).toBe(0);
    });

    test('X2 — what is held at the edge takes the field along, for as long as it is held', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 5);
        const scrollLeft = () => page.evaluate(() => document.querySelector('.arrangement-scroll')!.scrollLeft);
        const before = await scrollLeft();
        const edge = page.viewportSize()!.width - 5;

        const clip = clips(page).first();
        const from = await clipGrabPoint(page, clip);
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(edge, from.y, { steps: 12 });
        // The hand rests from here on.
        await expect.poll(async () => (await scrollLeft()) - before).toBeGreaterThan(450);
        const box = (await clip.boundingBox())!;
        expect(box.x, 'the clip stays in the hand').toBeLessThan(edge);
        expect(box.x + box.width).toBeGreaterThan(edge);
        await page.mouse.up();
        const left = await scrollLeft();
        await page.waitForTimeout(150);
        expect(await scrollLeft(), 'let go, it stands').toBe(left);
    });

    test('X2 — a stretch of time is drawn as it will be chosen, and goes on past the edge', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 5);
        const range = () => page.evaluate(() => [...document.querySelectorAll('.arrangement-range-selection')].map((element) => { const box = element.getBoundingClientRect(); return { width: box.width, height: box.height, label: element.getAttribute('aria-label') }; }));
        const field = (await page.locator('.arrangement-field-overlay').boundingBox())!;
        const edge = page.viewportSize()!.width - 5;
        // Free paper in any lane, with room to pull.
        const free = await page.evaluate(({ left, right }) => {
            for (const lane of document.querySelectorAll('.arrangement-lane')) {
                const { top, height } = lane.getBoundingClientRect();
                for (let x = left + 20; x < right - 120; x += 8) if (document.elementFromPoint(x, top + height / 2) === lane) return { x, y: top + height / 2, height };
            }
            return null;
        }, { left: field.x, right: edge });
        expect(free, 'free paper in a lane').not.toBeNull();

        await page.mouse.move(free!.x, free!.y);
        await page.mouse.down();
        await page.mouse.move(edge, free!.y, { steps: 8 });
        await expect.poll(async () => (await range())[0]?.width ?? 0).toBeGreaterThan(field.width);
        const [held] = await range();
        expect(held!.height, 'only in the lane it is in').toBeCloseTo(free!.height, 0);
        await page.mouse.up();
        const kept = await range();
        expect(kept).toHaveLength(1);
        expect(kept[0]!.width).toBeGreaterThanOrEqual(held!.width);
    });

    test('X3 — lane divider and header-width handles are view state, not history', async ({ page }) => {
        await openCorePaperSketch(page);
        const laneHeights = () => page.evaluate(() => [...document.querySelectorAll('.arrangement-lane')].map((element) => Math.round(element.getBoundingClientRect().height)));
        const headerWidth = () => page.evaluate(() => Math.round(document.querySelector('.arrangement-track__header')!.getBoundingClientRect().width));
        const cursor = await historyLength(page);
        const original = await laneHeights();

        const grip = (await page.locator('.arrangement-lane__resize').first().boundingBox())!;
        await dragBy(page, { x: grip.x + 600, y: grip.y + 2 }, 0, 60, { steps: 10 });
        const afterOne = await laneHeights();
        expect(afterOne[0]).toBeGreaterThan(original[0]!);
        expect(afterOne.slice(1), 'a plain divider drag resizes ONE lane').toEqual(original.slice(1));

        const gripAgain = (await page.locator('.arrangement-lane__resize').first().boundingBox())!;
        await dragBy(page, { x: gripAgain.x + 600, y: gripAgain.y + 2 }, 0, 40, { steps: 10, modifiers: ['Alt'] });
        const afterAlt = await laneHeights();
        expect(new Set(afterAlt).size, 'Alt resizes EVERY lane to the same height').toBe(1);

        await page.locator('.arrangement-lane__resize').first().dblclick();
        await expect.poll(async () => (await laneHeights())[0]).toBe(72);

        const widthBefore = await headerWidth();
        const handle = (await page.locator('.arrangement-header-resize').boundingBox())!;
        await dragBy(page, { x: handle.x + 3, y: handle.y + 120 }, 80, 0, { steps: 10 });
        await expect.poll(headerWidth).toBeGreaterThan(widthBefore);

        expect(await historyLength(page), 'zoom, lane height and header width are never verbs').toBe(cursor);
    });

    test('X4 — the transport stands centred above the timeline and covers nothing of it, at any width', async ({ page }) => {
        await openCorePaperSketch(page);
        for (const width of [1280, 1024, 900]) {
            await page.setViewportSize({ width, height: 820 });
            await settleField(page);
            const pill = (await page.locator('.oj-transport').boundingBox())!;
            const dock = (await page.locator('.arrangement-surface').boundingBox())!;
            expect(Math.abs(pill.x + pill.width / 2 - width / 2), `centred at ${width}px`).toBeLessThanOrEqual(1);
            expect(pill.y + pill.height, `clear of the ruler at ${width}px`).toBeLessThanOrEqual(dock.y);
        }
    });

    test('X5 — inside a clip notes are drawn, transposed and moved, stay chosen, and Ctrl+Z reaches each step', async ({ page }) => {
        await openCorePaperSketch(page);
        const inside = await goInsideClip(page, clips(page).first());
        const cursor = await historyLength(page);
        const before = await notesOfClip(page, 't0.c0');

        // DRAW. The new note is the chosen one.
        const at = await emptySquare(inside, 160);
        await page.mouse.dblclick(at.x, at.y);
        await expect.poll(async () => (await notesOfClip(page, 't0.c0')).length).toBe(before.length + 1);
        const drawn = (await notesOfClip(page, 't0.c0')).find((note) => !before.some((item) => item.id === note.id))!;
        const now = async () => (await notesOfClip(page, 't0.c0')).find((item) => item.id === drawn.id)!;
        expect((await selectionOf(page)).noteIds, 'drawing a note chooses it').toEqual([drawn.id]);

        // TRANSPOSE it with the arrows.
        await focusNotes(page);
        await page.keyboard.press('ArrowUp');
        await expect.poll(async () => (await now()).pitch).toBe(drawn.pitch + 1);

        // MOVE it by hand.
        const box = (await inside.locator(`.piano-roll-note[data-note-id="${drawn.id}"]`).boundingBox())!;
        await dragBy(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, 60, 0, { steps: 10 });
        await expect.poll(async () => (await now()).tick).not.toBe(drawn.tick);
        expect((await selectionOf(page)).noteIds, 'a moved note stays chosen').toEqual([drawn.id]);
        expect((await selectionOf(page)).timeRange, 'and nothing of the song is chosen instead').toBeNull();

        // UNDO, three times, without leaving the clip.
        expect(await historyLength(page), 'draw, transpose and move are three steps').toBe(cursor + 3);
        for (let step = 0; step < 3; step++) await page.keyboard.press('Control+z');
        await expect.poll(async () => JSON.stringify(await notesOfClip(page, 't0.c0'))).toBe(JSON.stringify(before));
        await expect(inside).toBeVisible();
    });

    test('X6 — an agent edit that arrives mid-gesture queues, then lands as its own undo', async ({ page }) => {
        await openCorePaperSketch(page);
        await zoomIn(page, 4);
        const cursor = await historyLength(page);
        await dragClip(page, clips(page).first(), 60, 0, { hold: true, dwell: 100 });
        await bridge<string>(page, 'ask', { words: 'Set the tempo to 111.', calls: [{ name: 'edit_song', args: { verbs: [{ kind: 'setTempo', tempoBpm: 111 }] } }], says: 'The tempo is 111.' });
        await page.waitForTimeout(300);
        expect(((await snapshot(page)) as { tempoBpm: number }).tempoBpm, 'the agent edit waits for the hand').not.toBe(111);
        expect(await historyLength(page)).toBe(cursor);

        await releaseDrag(page);

        await expect.poll(async () => ((await snapshot(page)) as { tempoBpm: number }).tempoBpm).toBe(111);
        expect(await historyLength(page), 'the gesture and the queued edit are two undo steps').toBe(cursor + 2);
    });

    test('X7 — the loop brace moves and resizes, and Ctrl+M drops a marker at the playhead', async ({ page }) => {
        await openCorePaperSketch(page);
        const metrics = await fieldMetrics(page);
        const braces = (await page.locator('.arrangement-braces-row').boundingBox())!;
        const y = braces.y + braces.height / 2;
        await dragBy(page, { x: tickToX(metrics, 2 * metrics.ticksPerBar), y }, 4 * metrics.pxPerBar, 0, { steps: 12 });
        const created = (await locationsOf(page)).find((location) => location.kind === 'loop')!;

        const brace = (await page.locator('.arrangement-loop-brace').boundingBox())!;
        await dragBy(page, { x: brace.x + brace.width / 2, y }, Math.round(3 * metrics.pxPerBar), 0, { steps: 12 });
        const moved = (await locationsOf(page)).find((location) => location.kind === 'loop')!;
        expect(moved.startTick).toBeGreaterThan(created.startTick);
        expect(moved.endTick! - moved.startTick, 'moving a brace keeps its length').toBe(created.endTick! - created.startTick);

        const again = (await page.locator('.arrangement-loop-brace').boundingBox())!;
        await dragBy(page, { x: again.x + again.width - 3, y }, Math.round(metrics.pxPerBar), 0, { steps: 10 });
        const resized = (await locationsOf(page)).find((location) => location.kind === 'loop')!;
        expect(resized.startTick).toBe(moved.startTick);
        expect(resized.endTick!).toBeGreaterThan(moved.endTick!);

        const marksBefore = await page.locator('.arrangement-section-chip--mark').count();
        await focusArrangement(page);
        await page.keyboard.press('Control+m');
        await expect(page.locator('.arrangement-section-chip--mark')).toHaveCount(marksBefore + 1);
    });

    test('X8 — a section chip renames in place, in one undo step', async ({ page }) => {
        await openCorePaperSketch(page);
        const cursor = await historyLength(page);
        const first = page.locator('.arrangement-section-chip:not(.arrangement-section-chip--mark) .arrangement-section-chip__label').first();
        const originalName = (await first.textContent())!.trim();

        await first.dblclick();
        const input = page.locator('input.arrangement-section-chip');
        await expect(input).toBeVisible();
        await input.fill('Chorus');
        await page.keyboard.press('Enter');

        await expect.poll(async () => (await locationsOf(page)).map((location) => location.name)).toContain('Chorus');
        expect(await historyLength(page)).toBe(cursor + 1);

        await focusArrangement(page);
        await page.keyboard.press('Control+z');
        await expect.poll(async () => (await locationsOf(page)).map((location) => location.name)).toContain(originalName);
    });
});
