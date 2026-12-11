import { expect, test } from '@playwright/test';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadCoreFixture, needsPageCore } from '../journeys/coreSupport';
import { expectAtMost, PERF_BUDGETS, traceFrames, type FrameStats } from './tracing';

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
} as const;

/*
 * J8 on the new core, in a page. The arrangement is the same page; the song
 * behind it is the engine's. The engine in a page takes minutes to build a
 * hundred tracks (each patch edit costs more the larger the patch is, on the
 * audio thread), so the interaction budgets are measured on the page without
 * waiting for it, and the playhead phase, which needs the engine to play the
 * song, is the product gap below.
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
        await expect(page.locator('.arrangement-clip').first()).toBeVisible();
        const drag = await traceFrames(page, join(tracesDir, 'drag.json'), async () => {
            const clip = page.locator('.arrangement-clip').first();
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

    test('the engine in the page builds the hundred-track song and plays it, the playhead within budget', async ({ page }) => {
        test.fixme(true, 'Product gap: the engine in a page builds tracks ever slower as the patch grows (10 tracks 1.2 s, the next 30 10.6 s, the next 60 67 s), on the audio thread: a hundred-track song is not playable in minutes');
        test.setTimeout(180_000);
        await loadCoreFixture(page, 'hundredTracks');
        await page.locator('.arrangement-scroll').evaluate((element) => { element.scrollTop = element.scrollHeight * 0.55; });
        const playhead = await traceFrames(page, join(RESULTS_DIR, 'traces-core', 'playhead.json'), async () => {
            await page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Play', exact: true }).click();
            await expect(page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
            await page.waitForTimeout(5_000);
            await page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Pause', exact: true }).click();
        });
        expectAtMost(playhead.stats.droppedFrames, 'playheadDroppedFrames', `playhead: frames=${playhead.stats.frameCount}, dropped=${playhead.stats.droppedFrames}`);
    });
});
