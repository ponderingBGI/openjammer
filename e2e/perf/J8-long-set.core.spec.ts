import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { askEngine, editsSaved, engineTrackCount, loadCoreFixture, needsPageCore, playheadDisplay, waitForSongBound } from '../journeys/coreSupport';
import { PERF_BUDGETS, traceFrames, type FrameStats } from './tracing';

interface PerfSummary {
    generatedAt: string;
    indicativeHostNumbers: true;
    budgets: typeof PERF_BUDGETS;
    coldOpenMs: number;
    phases: Record<'scroll' | 'zoom' | 'drag', FrameStats>;
}

const RESULTS_DIR = process.env.OJ_PERF_RESULTS_DIR ?? 'perf-results';

/*
 * The regression ceilings of the page core's interaction phases. The
 * doctrine's targets (`PERF_BUDGETS`) are not met yet on either engine; the
 * old J8 skips when one is missed, which also hides any regression. Here a
 * missed target is an annotation and these ceilings fail the test. Measured
 * on 2026-12-11, five runs on a 4-core host under a load of 6 to 10: scroll
 * p95 64–337 ms, zoom p95 86–203 ms, drag max 63–179 ms. A ceiling is about
 * 1.5 to 3 times the worst of those: what it catches is a page that stalls
 * for half a second a frame, not noise.
 */
const CORE_CEILINGS = {
    scrollP95Ms: { limit: 500, rationale: 'Worst seen 337 ms on a loaded host; past half a second a frame the scroll has stalled.' },
    zoomP95Ms: { limit: 500, rationale: 'Worst seen 203 ms on a loaded host; past half a second a frame the zoom has stalled.' },
    dragMaxMs: { limit: 500, rationale: 'Worst seen 179 ms on a loaded host; a clip held still for half a second has stalled.' },
    playheadMaxMs: { limit: 500, rationale: 'Worst seen 124 ms with a hundred tracks playing, load 2 to 4 (32 to 62 frames dropped of about 345); a playhead that stands still for half a second while the song plays has stalled.' },
} as const;

/*
 * How long the engine in the page may take to hold the hundred-track song
 * once the arrangement shows it. The hundred-track song, 43,402 song ops sent
 * as eleven `song ops` requests, then each track's nodes (1,101 patch lines,
 * a few asked ahead of their answers), in 2.6 to 3.9 s (3 runs, 2026-12-11,
 * 4 cores, load 2 to 3; it took 10 to 12 s before the page followed an edit's
 * ops once rather than per op). From the fixture to every track bound, with
 * the main thread slowed 2x: 4.6 to 5.5 s (3 runs). The ceiling is more than
 * three times the slowest of these.
 */
const BUILD_CEILING_MS = 20_000;

/*
 * J8 on the new core, in a page. The arrangement is the same page; the song
 * behind it is the engine's. The interaction budgets are measured on the
 * page without waiting for the engine; the playhead phase waits until the
 * engine holds every track, then plays the song.
 */
needsPageCore();

test.describe('@perf J8 Long Set on the core', () => {
    test('hundred-track arrangement stays within interaction budgets on the page core', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        const tracesDir = join(RESULTS_DIR, 'traces-core');
        const cold = await traceFrames(page, join(tracesDir, 'cold-open.json'), async () => {
            const started = performance.now();
            await loadCoreFixture(page, 'hundredTracks', { bound: false });
            await expect(page.locator('.arrangement-track')).not.toHaveCount(0);
            await expect(page.locator('.arrangement-clip')).not.toHaveCount(0);
            await expect(page.locator('.arrangement-scroll')).toBeVisible();
            return performance.now() - started;
        });
        const coldOpenMs = Number(cold.result.toFixed(3));

        const scroll = await traceFrames(page, join(tracesDir, 'scroll.json'), async () => {
            await page.locator('.arrangement-scroll').evaluate(async (element) => {
                element.scrollTop = 0;
                const max = element.scrollHeight - element.clientHeight;
                const started = performance.now();
                await new Promise<void>((resolve) => {
                    const step = (now: number) => {
                        const progress = Math.min(1, (now - started) / 2_400);
                        element.scrollTop = max * progress;
                        if (progress < 1) requestAnimationFrame(step); else requestAnimationFrame(() => resolve());
                    };
                    requestAnimationFrame(step);
                });
            });
        });

        const zoom = await traceFrames(page, join(tracesDir, 'zoom.json'), async () => {
            const surface = page.locator('.arrangement-scroll');
            const box = await surface.boundingBox();
            if (!box) throw new Error('Arrangement scroll surface has no layout box');
            await page.mouse.move(box.x + box.width * 0.58, box.y + box.height * 0.42);
            await page.keyboard.down('Control');
            for (let index = 0; index < 48; index += 1) {
                await page.mouse.wheel(0, index < 24 ? -14 : 14);
                await page.waitForTimeout(17);
            }
            await page.keyboard.up('Control');
            await page.waitForTimeout(100);
        });

        await page.locator('.arrangement-scroll').evaluate((element) => { element.scrollTop = 0; element.scrollLeft = 0; });
        // The first clip of the first track, by its id: `.arrangement-clip` first in the
        // page may still be one of a lane scrolled past, about to be taken out.
        const firstClip = await page.evaluate(() => {
            const track = (window as unknown as { __openjammerE2E: { snapshot(): { tracks: Array<{ clips: Array<{ id: string; startTick: number }> }> } | null } }).__openjammerE2E.snapshot()?.tracks[0];
            return [...(track?.clips ?? [])].sort((a, b) => a.startTick - b.startTick)[0]?.id;
        });
        if (!firstClip) throw new Error('The first track has no clip');
        const clip = page.locator(`.arrangement-clip[data-clip-id="${firstClip}"]`);
        await expect(clip).toBeVisible();
        const drag = await traceFrames(page, join(tracesDir, 'drag.json'), async () => {
            const box = await clip.boundingBox();
            if (!box) throw new Error('Clip preview target has no layout box');
            const startX = box.x + Math.min(20, box.width / 2);
            const startY = box.y + box.height / 2;
            await page.mouse.move(startX, startY);
            await page.mouse.down();
            const started = performance.now();
            let step = 0;
            while (performance.now() - started < 2_000) {
                await page.mouse.move(startX + 35 + (step % 2), startY, { steps: 2 });
                await page.waitForTimeout(16);
                step += 1;
            }
            await page.mouse.up();
        });

        const summary: PerfSummary = {
            generatedAt: new Date().toISOString(),
            indicativeHostNumbers: true,
            budgets: PERF_BUDGETS,
            coldOpenMs,
            phases: { scroll: scroll.stats, zoom: zoom.stats, drag: drag.stats },
        };
        const summaryPath = join(RESULTS_DIR, 'j8-core-stats.json');
        await mkdir(dirname(summaryPath), { recursive: true });
        await writeFile(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
        await testInfo.attach('J8 frame statistics', { path: summaryPath, contentType: 'application/json' });

        const frameDetails = (label: string, stats: FrameStats) => `${label}: marker=${stats.marker}, frames=${stats.frameCount}, p95=${stats.p95Ms}ms, max=${stats.maxMs}ms, dropped=${stats.droppedFrames}`;
        // Soft, so a slow cold open still fails the test without hiding what the phases below measured.
        expect.soft(coldOpenMs, `coldOpenMs exceeded: ${coldOpenMs}ms > ${PERF_BUDGETS.coldOpenMs.limit}ms. Cold trace frames: ${cold.stats.frameCount}.\nBudget rationale: ${PERF_BUDGETS.coldOpenMs.rationale}`).toBeLessThanOrEqual(PERF_BUDGETS.coldOpenMs.limit);

        // The doctrine's tight targets are not met yet (TODO(T4-known-J8-exceedance)), on either engine:
        // each one missed is said beside the result, and does not stop the test.
        const targets = [
            ['scrollP95Ms', scroll.stats.p95Ms, frameDetails('scroll', scroll.stats)],
            ['zoomP95Ms', zoom.stats.p95Ms, frameDetails('zoom', zoom.stats)],
            ['dragMaxMs', drag.stats.maxMs, frameDetails('drag', drag.stats)],
        ] as const;
        // A phase that traced no frames measured nothing, and would pass any ceiling.
        for (const [label, stats] of [['scroll', scroll.stats], ['zoom', zoom.stats], ['drag', drag.stats]] as const) expect(stats.frameCount, `${label} traced its frames`).toBeGreaterThan(1);
        for (const [budget, actual, details] of targets) {
            if (actual > PERF_BUDGETS[budget].limit) testInfo.annotations.push({ type: 'known J8 exceedance', description: `${budget} ${actual}ms > target ${PERF_BUDGETS[budget].limit}ms. ${details}` });
        }
        // What fails the test: a regression past the ceilings, far above what the page does today.
        for (const [budget, actual, details] of targets) {
            const ceiling = CORE_CEILINGS[budget];
            expect(actual, `${budget} regressed: ${actual}ms > ceiling ${ceiling.limit}ms. ${details}\nCeiling rationale: ${ceiling.rationale}`).toBeLessThanOrEqual(ceiling.limit);
        }
    });

    test('the engine in the page builds the hundred-track song and plays it, the playhead moving', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        await loadCoreFixture(page, 'hundredTracks', { bound: false });
        // The arrangement shows the song at once; the engine is sent the song, then
        // each track's nodes, after.
        // A wait that runs out says how many tracks were bound (the test has 180 s).
        const builtMs = await waitForSongBound(page, BUILD_CEILING_MS);
        await editsSaved(page);
        expect(await engineTrackCount(page)).toBe(100);
        testInfo.annotations.push({ type: 'built', description: `the engine held the hundred tracks ${builtMs} ms after the arrangement showed them` });

        const transport = page.getByRole('group', { name: 'Transport' });
        await page.locator('.arrangement-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight * 0.55; });
        const parked = await playheadDisplay(page);
        const playhead = await traceFrames(page, join(RESULTS_DIR, 'traces-core', 'playhead.json'), async () => {
            await transport.getByRole('button', { name: 'Play', exact: true }).click();
            await expect(transport.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
            // Within two beats of the song's tempo the pill must move on.
            await expect.poll(() => playheadDisplay(page), { timeout: 3_000, message: 'the playhead did not advance' }).not.toBe(parked);
            expect((await askEngine(page, 'transport')).join(' ')).toMatch(/\bplaying\b/);
            // The phase the trace measures: five seconds of the song rolling.
            await page.waitForTimeout(5_000);
            await transport.getByRole('button', { name: 'Pause', exact: true }).click();
        });
        // Paused, the play button offers to go back to where playback started (as in J1).
        await expect(transport.getByRole('button', { name: 'Return to where playback started', exact: true })).toBeVisible();
        const stoppedAt = await playheadDisplay(page);
        expect(stoppedAt, 'the playhead moved on over the five seconds').not.toBe(parked);
        testInfo.annotations.push({ type: 'played', description: `playhead ${parked} -> ${stoppedAt}; frames=${playhead.stats.frameCount}, p95=${playhead.stats.p95Ms}ms, dropped=${playhead.stats.droppedFrames}` });
        expect(playhead.stats.frameCount, 'the playhead phase traced its frames').toBeGreaterThan(1);
        // The doctrine's target, no frame dropped, is not met yet with a hundred tracks playing
        // (TODO(T4-known-J8-exceedance), as for the phases above, and as the old engine's J8):
        // a missed target is said beside the result. What fails the test is a stall.
        const details = `playhead: frames=${playhead.stats.frameCount}, p95=${playhead.stats.p95Ms}ms, max=${playhead.stats.maxMs}ms, dropped=${playhead.stats.droppedFrames}`;
        if (playhead.stats.droppedFrames > PERF_BUDGETS.playheadDroppedFrames.limit) testInfo.annotations.push({ type: 'known J8 exceedance', description: `playheadDroppedFrames ${playhead.stats.droppedFrames} > target ${PERF_BUDGETS.playheadDroppedFrames.limit}. ${details}` });
        const ceiling = CORE_CEILINGS.playheadMaxMs;
        expect(playhead.stats.maxMs, `playheadMaxMs regressed: ${playhead.stats.maxMs}ms > ceiling ${ceiling.limit}ms. ${details}\nCeiling rationale: ${ceiling.rationale}`).toBeLessThanOrEqual(ceiling.limit);
    });
});
