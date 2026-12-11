import { test, expect, type Page } from '@playwright/test';
import type { Arrangement } from '../src/song/types';
import { askEngine, editsSaved, needsPageCore, noFilesWarnings, openCoreStarter, snapshot } from './journeys/coreSupport';

const openCorePaperSketch = (page: Page) => openCoreStarter(page, 'Paper Sketch');

/**
 * `timeline-preview.spec.ts` on the new core, in a page. The old spec
 * watched what the page posted to the old worklet; here the page talks to
 * the engine in its worklet in the lines of `oj serve`'s door, and the spec
 * watches those lines (the session's one way out, wrapped in the page as
 * the old spec wrapped the worklet's port). What it proves is the same: the
 * authored song is already the engine's, so Play and Pause send the
 * transport one verb each and no notes; a drawn note is the engine's; a
 * quantize is one undo.
 */
needsPageCore();

const WARN_ALLOWLIST: RegExp[] = [
    /cross-origin isolated/i,
    /AudioContext was (not allowed|prevented)/i,
    /was prevented from loading/i,
    /Tracking Prevention/i,
    /Synchronous XMLHttpRequest/i,
    // Chromium's hint when the preloaded Outfit font is not drawn within a few
    // seconds of load: a new project's page is a reload with an empty canvas,
    // which can draw no Outfit text that soon on a busy runner (see the hand-back).
    /outfit-variable\.woff2 was preloaded using link preload but not used/i,
];
const ERROR_ALLOWLIST: RegExp[] = [/Web MIDI API/i];

/** From now on, keep every line the page sends its engine in `window.__ojSent`. */
async function watchLines(page: Page): Promise<void> {
    await page.evaluate(() => {
        const w = window as unknown as { __ojSent: string[]; __ojCore: { session: { ask(line: string, ...rest: unknown[]): unknown } } };
        w.__ojSent = [];
        const session = w.__ojCore.session;
        const ask = session.ask.bind(session);
        session.ask = (line: string, ...rest: unknown[]) => {
            w.__ojSent.push(line);
            return ask(line, ...rest);
        };
    });
}
const sent = (page: Page) => page.evaluate(() => [...(window as unknown as { __ojSent: string[] }).__ojSent]);
const clearSent = (page: Page) => page.evaluate(() => { (window as unknown as { __ojSent: string[] }).__ojSent.length = 0; });

test.describe('Timeline live preview on the core', () => {
    test('Play rolls the engine transport on the song it holds; Pause sends one verb and no notes', async ({ page }) => {
        const consoleErrors: string[] = [];
        const consoleWarnings: string[] = [];
        page.on('console', (msg) => {
            if (msg.type() === 'error') consoleErrors.push(msg.text());
            else if (msg.type() === 'warning') consoleWarnings.push(msg.text());
        });
        const pageErrors: string[] = [];
        page.on('pageerror', (e) => pageErrors.push(e.stack ?? e.message));

        await openCoreStarter(page, 'Paper Sketch');
        const allowed = [...WARN_ALLOWLIST, ...(await noFilesWarnings(page))];
        await expect(page.locator('.arrangement-track')).toHaveCount(3);
        await expect(page.locator('.arrangement-clip')).toHaveCount(3);

        // A Linear ramp on a new automation lane, of a track that has none yet: it is the song's, in the engine.
        const bare = (await snapshot(page) as Arrangement).tracks.find((track) => !(track.automation ?? []).length)!;
        await page.getByRole('button', { name: `Show automation for ${bare.name}` }).click();
        const automation = page.locator('.arrangement-automation__field').first();
        await expect(automation).toBeVisible();
        await page.getByRole('tab', { name: 'Linear' }).first().click();
        const pointsBefore = await automation.locator('.arrangement-automation__point').count();
        await automation.dblclick({ position: { x: 24, y: 72 } });
        await automation.dblclick({ position: { x: 160, y: 20 } });
        await expect(automation.locator('.arrangement-automation__point')).toHaveCount(pointsBefore + 2);
        // Every edit of the lane is answered before the song is taken as it stands: the lane, its curve and both points.
        await editsSaved(page);
        const pointsOf = (line: string) => (line.match(/\bpoints="([^"]*)"/)?.[1] ?? '').trim().split(/\s+/).filter(Boolean).length;
        const song = (await askEngine(page, 'song')).sort();
        expect(
            song.some((l) => / automation\b/.test(l) && /\binterp="Linear"/.test(l) && pointsOf(l) === pointsBefore + 2),
            `the engine holds the Linear lane with both points: ${song.filter((l) => / automation\b/.test(l)).join(' | ')}`,
        ).toBe(true);

        await watchLines(page);
        const transport = page.getByRole('group', { name: 'Transport' });

        // PLAY: the song is already there; one transport verb, and the engine's playhead moves.
        const playheadBefore = await page.locator('.arrangement-playhead').evaluate((element) => (element as HTMLElement).style.transform);
        await transport.getByRole('button', { name: 'Play', exact: true }).click();
        await expect.poll(() => page.locator('.arrangement-playhead').evaluate((element) => (element as HTMLElement).style.transform)).not.toBe(playheadBefore);
        await expect.poll(async () => (await askEngine(page, 'transport')).join(' ')).toMatch(/\bplaying\b/);
        const onPlay = await sent(page);
        expect(onPlay.filter((l) => /^transport \S+ play\b|^transport play\b/.test(l)), `Play sends the transport one verb: ${onPlay.join(' | ')}`).toHaveLength(1);
        expect(onPlay.some((l) => l.startsWith('note ')), 'Play sends no notes').toBe(false);
        expect(onPlay.some((l) => /^song (node|del|set|wire)/.test(l)), 'Play edits nothing of the song').toBe(false);

        // PAUSE: one verb, no note-off flood: held notes are the engine's to let go.
        await clearSent(page);
        await transport.getByRole('button', { name: 'Pause', exact: true }).click();
        await expect.poll(async () => (await askEngine(page, 'transport')).join(' ')).not.toMatch(/\bplaying\b/);
        const onPause = await sent(page);
        expect(onPause.filter((l) => /^transport\b.*\b(pause|stop)\b/.test(l)), `Pause sends the transport one verb: ${onPause.join(' | ')}`).toHaveLength(1);
        expect(onPause.some((l) => l.startsWith('note ')), 'Pause sends no notes').toBe(false);
        expect((await askEngine(page, 'song')).sort(), 'playing changed nothing of the song').toEqual(song);

        // The piano roll: a note drawn goes into the engine's song, and a quantize is one undo.
        await page.locator('.arrangement-clip').first().dblclick({ position: { x: 28, y: 34 } });
        const roll = page.locator('.piano-roll--inline');
        await expect(roll).toBeVisible();
        await page.getByRole('button', { name: 'Snap to grid' }).click();
        const noteCount = await roll.locator('.piano-roll-note:not(.piano-roll-note--elsewhere):not(.piano-roll-note--draw)').count();
        await clearSent(page);
        await roll.locator('.piano-roll__field').evaluate((element) => {
            const rect = element.getBoundingClientRect();
            element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: rect.left + 137, clientY: rect.top + 9 }));
        });
        await expect(roll.locator('.piano-roll-note:not(.piano-roll-note--elsewhere):not(.piano-roll-note--draw)')).toHaveCount(noteCount + 1);
        // The note is the song's, in the engine (and is heard: the test below).
        await expect.poll(async () => (await sent(page)).some((l) => /^song node \S+ note /.test(l))).toBe(true);
        const selectedNote = roll.locator('.piano-roll-note.is-selected').last();
        const beforeQuantize = await selectedNote.evaluate((element) => (element as HTMLElement).style.left);
        await page.keyboard.press('Control+k');
        await page.locator('.command-bar-input').fill('Quantize selected notes');
        await page.getByText('Quantize selected notes', { exact: true }).click();
        await expect.poll(() => selectedNote.evaluate((element) => (element as HTMLElement).style.left)).not.toBe(beforeQuantize);
        await page.keyboard.press('Control+z');
        await expect.poll(() => selectedNote.evaluate((element) => (element as HTMLElement).style.left)).toBe(beforeQuantize);

        expect(pageErrors, 'no uncaught exceptions during timeline preview').toEqual([]);
        const unexpectedErrors = consoleErrors.filter((l) => !ERROR_ALLOWLIST.some((re) => re.test(l)));
        expect(unexpectedErrors, `unexpected console.error:\n${unexpectedErrors.join('\n')}`).toEqual([]);
        const unexpectedWarnings = consoleWarnings.filter((l) => !allowed.some((re) => re.test(l)));
        expect(unexpectedWarnings, `unexpected console.warn:\n${unexpectedWarnings.join('\n')}`).toEqual([]);
    });

    test('a note drawn in the piano roll is auditioned through the engine', async ({ page }) => {
        await openCoreStarter(page, 'Paper Sketch');
        await page.locator('.arrangement-clip').first().dblclick({ position: { x: 28, y: 34 } });
        const roll = page.locator('.piano-roll--inline');
        await expect(roll).toBeVisible();
        await watchLines(page);
        await roll.locator('.piano-roll__field').evaluate((element) => {
            const rect = element.getBoundingClientRect();
            element.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, clientX: rect.left + 137, clientY: rect.top + 9 }));
        });
        await expect.poll(async () => (await sent(page)).some((l) => l.startsWith('note ') && / on \d+/.test(l)), { message: 'the drawn note is auditioned through the engine' }).toBe(true);
        // On the track's own node, and let go: one note-off for the key, on the same node.
        const on = (await sent(page)).find((l) => /^note \S+ on \d+/.test(l))!;
        const [, node, key] = /^note (\S+) on (\d+)/.exec(on)!;
        expect((await askEngine(page, 'patch')).some((l) => new RegExp(`\\bnode ${node} timeline\\.track\\b`).test(l)), `${node} is a timeline.track`).toBe(true);
        await expect.poll(async () => (await sent(page)).filter((l) => l === `note ${node} off ${key}`).length, { message: 'the audition is let go' }).toBe(1);
        // The drawn note is the only edit, and the engine refused none.
        await editsSaved(page);
    });

    test("the starter's own automation lane shows, and can be moved, on the core", async ({ page }) => {
        await openCorePaperSketch(page);
        await page.getByRole('button', { name: /Show automation for/i }).first().click();
        const field = page.locator('.arrangement-automation__field').first();
        await expect(field).toBeVisible();
        const points = field.locator('.arrangement-automation__point');
        await expect(points.first()).toBeVisible();
        await expect(field.locator('.arrangement-automation__curve path')).toHaveAttribute('d', /^M /);
        // It is heard: the lift moves the cutoff of a filter on the chords' own strip.
        await expect(page.locator('.arrangement-automation__status')).toHaveCount(0);
        await expect.poll(async () => (await askEngine(page, 'song')).some((l) => / automation\b.*target="\S+-filter\.cutoff"/.test(l)), { timeout: 10_000 }).toBe(true);
        await expect.poll(async () => (await askEngine(page, 'patch')).some((l) => /\bnode \S+-filter audio\.filter\b/.test(l)), { timeout: 10_000 }).toBe(true);
        // And moved: a point drawn on it is the engine's.
        const before = await points.count();
        await field.dblclick({ position: { x: 60, y: 20 } });
        await expect(points).toHaveCount(before + 1);
        // Every edit is answered before the song is read: the lane holds the new point.
        await editsSaved(page);
        const lane = (await askEngine(page, 'song')).find((l) => / automation\b.*target="\S+-filter\.cutoff"/.test(l)) ?? '';
        expect((/points="([^"]*)"/.exec(lane)?.[1] ?? '').split(/\s+/).filter(Boolean).length, `the engine's lane has the new point: ${lane}`).toBe(before + 1);
    });
});
