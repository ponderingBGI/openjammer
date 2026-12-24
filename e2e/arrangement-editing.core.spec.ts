import { expect, test, type Page } from '@playwright/test';
import { askEngine, needsPageCore, openCoreStarter, settleField, showCanvas } from './journeys/coreSupport';
import { laneHead, laneTool, levelOf, pullLevel } from './helpers/laneHead';

/**
 * The arrangement's editing laws on the new core, in a page: the same
 * gestures as `arrangement-editing.spec.ts`, on the song the engine keeps,
 * and recording on the engine's own transport.
 */
needsPageCore();

/**
 * Paper Sketch on the core. There is no Song node to add from the canvas
 * menu on the core: the song is the timeline beside the patch, and the
 * arrangement is reached from the surface switch.
 */
async function openPaperSketch(page: Page) {
    await openCoreStarter(page, 'Paper Sketch');
    await expect(page.locator('.arrangement-clip')).toHaveCount(3);
}

async function dragHorizontally(page: Page, clipIndex: number, delta: number) {
    const clip = page.locator('.arrangement-clip').nth(clipIndex);
    const box = (await clip.boundingBox())!;
    const x = box.x + Math.min(15, box.width / 2);
    const y = box.y + box.height / 2;
    await clip.hover({ position: { x: Math.min(15, box.width / 2), y: box.height / 2 }, force: true });
    await page.mouse.down();
    await page.mouse.move(x + delta, y, { steps: 8 });
    await page.mouse.up();
}

test.describe('Wave 4a arrangement editing on the core', () => {
    test('a closed timeline is out of the tab order, and the canvas stays live', async ({ page }) => {
        await openPaperSketch(page);
        const arrangement = page.locator('[data-surface-root="arrangement"]');
        await showCanvas(page);
        await expect(arrangement).toBeHidden();
        await expect(arrangement).toHaveAttribute('inert');
        await expect(page.locator('[data-surface-root="canvas"]')).toBeVisible();
        await expect(page.locator('[data-surface-root="canvas"]')).not.toHaveAttribute('inert');
    });

    test('a pull on the head of a lane is its level, heard at once, and one step of undo', async ({ page }) => {
        await openPaperSketch(page);
        const head = laneHead(page);
        const before = await levelOf(head);
        const order = await page.locator('.arrangement-track__name').allTextContents();
        await pullLevel(page, head, -30);
        await expect.poll(() => levelOf(head)).toBeLessThan(before - 6);
        const said = 10 ** ((await levelOf(head)) / 20);
        // The engine plays at the level the head says, to the nearest dB.
        await expect.poll(async () => (await askEngine(page, 'song')).some((line) => Math.abs(Number(/ track .*\bgain=([\d.]+)/.exec(line)?.[1]) - said) < 0.03)).toBe(true);
        expect(await page.locator('.arrangement-track__name').allTextContents()).toEqual(order);
        await page.keyboard.press('Control+z');
        await expect.poll(() => levelOf(head)).toBe(before);
    });

    test('dragging a clip commits one step and Ctrl+Z restores it', async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
        await openPaperSketch(page);
        const clip = page.locator('.arrangement-clip').first();
        const before = await clip.evaluate((element) => (element as HTMLElement).style.left);
        await dragHorizontally(page, 0, 90);
        expect(errors).toEqual([]);
        await expect.poll(() => clip.evaluate((element) => (element as HTMLElement).style.left)).not.toBe(before);
        await page.keyboard.press('Control+z');
        await expect.poll(() => clip.evaluate((element) => (element as HTMLElement).style.left)).toBe(before);
    });

    test('S splits at the playhead and selects the part behind it', async ({ page }) => {
        await openPaperSketch(page);
        await page.locator('.arrangement-clip').first().click({ position: { x: 24, y: 35 } });
        const ruler = page.locator('.arrangement-ruler-viewport');
        await ruler.click({ position: { x: 120, y: 35 } });
        await page.keyboard.press('s');
        await expect(page.locator('.arrangement-clip')).toHaveCount(4);
        await expect(page.locator('.arrangement-clip.is-selected')).toHaveCount(1);
    });

    test('Ripple moves a later clip while Slide leaves it in place', async ({ page }) => {
        await openPaperSketch(page);
        const first = page.locator('.arrangement-clip').first();
        await first.click({ position: { x: 24, y: 35 } });
        await page.keyboard.press('Control+d');
        await page.keyboard.press('Control+d');
        // The view went along with the copies: all of the song again.
        await page.keyboard.press('Control+0');
        await expect(page.locator('.arrangement-clip')).toHaveCount(5);
        await settleField(page);
        const laneClips = page.locator('.arrangement-track').first().locator('.arrangement-clip');
        const later = laneClips.nth(2);
        const before = await later.evaluate((element) => (element as HTMLElement).style.left);
        await page.keyboard.press('r');
        await expect(page.locator('.arrangement-corner [data-mark="ripple"]')).toBeVisible();
        await laneClips.nth(1).click({ position: { x: 15, y: 35 }, force: true });
        await dragHorizontally(page, 1, 90);
        await expect.poll(() => later.evaluate((element) => (element as HTMLElement).style.left)).not.toBe(before);
    });

    test('with Ripple on, a clip pulled down lands on that track, and undo brings it back', async ({ page }) => {
        await openPaperSketch(page);
        const lanes = page.locator('.arrangement-track');
        const count = (lane: number) => lanes.nth(lane).locator('.arrangement-clip').count();
        const [first, second] = [await count(0), await count(1)];
        await page.keyboard.press('r');
        await expect(page.locator('.arrangement-corner [data-mark="ripple"]')).toBeVisible();
        const from = (await lanes.nth(0).locator('.arrangement-clip').first().boundingBox())!;
        const to = (await lanes.nth(1).boundingBox())!;
        const at = { x: from.x + 40, y: from.y + from.height * 0.8 };
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.move(at.x, to.y + to.height * 0.6, { steps: 8 });
        await page.mouse.up();
        await expect.poll(async () => [await count(0), await count(1)]).toEqual([first - 1, second + 1]);
        await page.keyboard.press('Control+z');
        await expect.poll(async () => [await count(0), await count(1)]).toEqual([first, second]);
    });
});

test.describe('Wave 4b clipboard and range editing on the core', () => {
    test('Play starts where the timeline is pressed, and what is copied goes behind it until one presses somewhere else', async ({ page }) => {
        await openPaperSketch(page);
        /** Where the line that shows the playhead stands, in the song. */
        const playhead = () => page.locator('.arrangement-playhead').evaluate((line) => new DOMMatrix(getComputedStyle(line).transform).m41);
        const leftOf = (at: number) => page.locator('.arrangement-clip').nth(at).evaluate((element) => Number.parseFloat((element as HTMLElement).style.left));
        const clip = page.locator('.arrangement-clip').first();
        const box = (await clip.boundingBox())!;
        const [start, width] = [await leftOf(0), box.width];

        await page.mouse.click(box.x + width * 0.6, box.y + box.height * 0.8);
        await expect.poll(playhead).toBeGreaterThan(start + width * 0.4);
        const pointed = await playhead();
        expect(pointed).toBeLessThan(start + width * 0.8);
        // The engine is there: it plays from there, and Stop comes back.
        await page.keyboard.press('Space');
        await expect.poll(playhead).toBeGreaterThan(pointed + 2);
        await page.keyboard.press('Space');
        await expect.poll(playhead).toBeCloseTo(pointed, 0);

        /** The view goes along with what is put down, so not every clip is in sight: the engine has them all. */
        const inSong = async () => (await askEngine(page, 'song')).filter((line) => / clip .*\bat=/.test(line)).length;
        const chosen = () => page.locator('.arrangement-clip.is-selected').first().evaluate((element) => Number.parseFloat((element as HTMLElement).style.left));
        await page.keyboard.press('Control+c');
        await page.keyboard.press('Control+v');
        await expect.poll(inSong).toBe(4);
        expect(await chosen()).toBeGreaterThanOrEqual(start + width - 1);
        expect(await chosen()).toBeLessThan(start + width * 1.5);
        await page.keyboard.press('Control+z');
        await expect.poll(inSong).toBe(3);

        // A stretch of time in the lanes: Play starts where it does.
        const lane = (await page.locator('.arrangement-lane').nth(2).boundingBox())!;
        const field = (await page.locator('.arrangement-scroll').boundingBox())!;
        const right = field.x + field.width - 60;
        await page.mouse.move(right, lane.y + 12);
        await page.mouse.down();
        await page.mouse.move(right - 160, lane.y + 14, { steps: 6 });
        await page.mouse.up();
        // Both in one look: the paper may still move a little after the hand has let go.
        const edges = () => page.evaluate(() => {
            const left = (selector: string) => document.querySelector(selector)!.getBoundingClientRect().left;
            return { range: left('.arrangement-range-selection'), line: left('.arrangement-playhead'), field: left('.arrangement-scroll') };
        });
        await expect.poll(async () => { const { line, range } = await edges(); return Math.abs(line - range); }).toBeLessThan(2);
        const { range, field: from } = await edges();
        expect(range).toBeGreaterThan(from);
    });

    test('copy clip and paste twice advances by the clipboard extent', async ({ page }) => {
        await openPaperSketch(page);
        /** Where the clips of the song begin, those out of sight too. */
        const starts = async () => (await askEngine(page, 'song')).flatMap((line) => / clip\b.*\bat=(\d+)/.exec(line)?.[1] ?? []).map(Number).sort((a, b) => a - b);
        const before = await starts();
        await page.locator('.arrangement-clip').first().click({ position: { x: 24, y: 35 } });
        await page.keyboard.press('Control+c');
        await page.keyboard.press('Control+v');
        await page.keyboard.press('Control+v');
        await expect.poll(async () => (await starts()).length).toBe(before.length + 2);
        const [first, second] = (await starts()).filter((at) => !before.includes(at));
        expect(first).toBeGreaterThan(0);
        expect(second).toBeGreaterThan(first!);
    });

    test('range delete removes the middle and leaves two clip pieces', async ({ page }) => {
        await openPaperSketch(page);
        const clip = page.locator('.arrangement-clip').first();
        const clipBox = (await clip.boundingBox())!;
        const firstLaneBox = (await page.locator('.arrangement-lane').first().boundingBox())!;
        const emptyLaneBox = (await page.locator('.arrangement-lane').nth(2).boundingBox())!;
        await page.mouse.move(clipBox.x + clipBox.width * 0.3, emptyLaneBox.y + emptyLaneBox.height * 0.25);
        await page.mouse.down();
        await page.mouse.move(clipBox.x + clipBox.width * 0.7, firstLaneBox.y + firstLaneBox.height * 0.25, { steps: 6 });
        await page.mouse.up();
        await expect(page.locator('.arrangement-range-selection')).toBeVisible();
        const before = await page.locator('.arrangement-clip').count();
        await page.keyboard.press('Delete');
        await expect(page.locator('.arrangement-track').first().locator('.arrangement-clip')).toHaveCount(2);
        await expect.poll(() => page.locator('.arrangement-clip').count()).toBeGreaterThan(before);
    });

    test('the upper part of a clip marks time, and what is marked is pulled away, repeated and silenced by hand', async ({ page }) => {
        await openPaperSketch(page);
        const first = page.locator('.arrangement-track').first();
        const clips = first.locator('.arrangement-clip');
        const whole = (await clips.first().boundingBox())!;
        const mark = async (from: number, to: number) => {
            await page.mouse.move(whole.x + whole.width * from, whole.y + 8);
            await page.mouse.down();
            await page.mouse.move(whole.x + whole.width * to, whole.y + 10, { steps: 6 });
            await page.mouse.up();
        };
        const marked = first.locator('.arrangement-marked');
        await mark(0.25, 0.5);
        await expect(marked).toHaveCount(1);
        await expect(clips).toHaveCount(1);

        // Its lower part comes along with the hand, and what was there makes room.
        const part = (await marked.boundingBox())!;
        await page.mouse.move(part.x + part.width / 2, part.y + part.height * 0.8);
        await page.mouse.down();
        await page.mouse.move(part.x + part.width * 1.5, part.y + part.height * 0.8, { steps: 6 });
        await page.mouse.up();
        await expect(clips).toHaveCount(3);
        await expect.poll(async () => Math.round((await marked.boundingBox())!.x - part.x - part.width)).toBe(0);
        await page.keyboard.press('Control+z');
        await expect(clips).toHaveCount(1);
        await expect.poll(async () => Math.round((await marked.boundingBox())!.x - part.x)).toBe(0);

        // Its end is pulled, and nothing in the song moves.
        await page.mouse.move(part.x + part.width, part.y + 10);
        await page.mouse.down();
        await page.mouse.move(part.x + part.width * 1.5, part.y + 10, { steps: 6 });
        await page.mouse.up();
        await expect.poll(async () => Math.round((await marked.boundingBox())!.width / part.width * 2)).toBe(3);
        await expect(clips).toHaveCount(1);

        // Pressed, it is the clip under it that is chosen.
        await page.mouse.click(part.x + part.width / 2, part.y + part.height * 0.8);
        await expect(marked).toHaveCount(0);
        await expect(clips.first()).toHaveClass(/is-selected/);

        // The ring shows what would be, and lets it go again; done, it is one step.
        await mark(0.25, 0.5);
        await page.mouse.move(part.x + part.width / 2, part.y + part.height * 0.8);
        await page.mouse.down({ button: 'right' });
        await page.mouse.move(part.x + part.width / 2 - 50, part.y + part.height * 0.8, { steps: 4 });
        await expect(first.locator('.arrangement-clip.is-muted')).toHaveCount(1);
        await page.mouse.move(part.x + part.width / 2, part.y + part.height * 0.8, { steps: 4 });
        await expect(clips).toHaveCount(1);
        await page.mouse.move(part.x + part.width / 2 - 50, part.y + part.height * 0.8, { steps: 4 });
        await page.mouse.up({ button: 'right' });
        await expect(first.locator('.arrangement-clip.is-muted')).toHaveCount(1);
        await expect.poll(async () => (await askEngine(page, 'song')).filter((line) => / clip .*\bmute\b/.test(line)).length).toBe(1);
        await page.keyboard.press('Control+z');
        await expect(clips).toHaveCount(1);
    });

    test('a marked part has a level of its own, and the arrows move it over what is there', async ({ page }) => {
        await openPaperSketch(page);
        const first = page.locator('.arrangement-track').first();
        const clips = first.locator('.arrangement-clip');
        const whole = (await clips.first().boundingBox())!;
        await page.mouse.move(whole.x + whole.width * 0.25, whole.y + 8);
        await page.mouse.down();
        await page.mouse.move(whole.x + whole.width * 0.5, whole.y + 10, { steps: 6 });
        await page.mouse.up();
        const [marked, line] = [first.locator('.arrangement-marked'), first.locator('.arrangement-marked__level')];
        // What the clips' lines say other than 0 dB.
        const gains = async () => (await askEngine(page, 'song')).flatMap((one) => [...(/ clip .*gain_points="([^"]*)"/.exec(one)?.[1] ?? '').matchAll(/:([\d.]+)/g)]).map(([, gain]) => Number(gain)).filter((gain) => gain !== 1);

        // Pulled down, only the part is quieter; Escape takes a pull back and leaves it marked.
        const at = (await line.boundingBox())!;
        const x = at.x + at.width / 2;
        await page.mouse.move(x, at.y + at.height / 2);
        await page.mouse.down();
        await page.mouse.move(x, at.y + at.height / 2 + 12, { steps: 5 });
        await page.mouse.up();
        // The clip stays in one piece, and its line goes down where the part begins and up where it ends.
        await expect(clips).toHaveCount(1);
        await expect.poll(async () => (await gains()).length).toBe(2);
        const [quiet, still] = await gains();
        expect(quiet).toBeLessThan(0.8);
        expect(still).toBe(quiet);
        const lower = (await line.boundingBox())!;
        await page.mouse.move(x, lower.y + lower.height / 2);
        await page.mouse.down();
        await page.mouse.move(x, lower.y - 8, { steps: 4 });
        await page.keyboard.press('Escape');
        await page.mouse.up();
        await expect(marked).toHaveCount(1);
        await expect.poll(gains).toEqual([quiet, still]);
        await page.mouse.dblclick(x, lower.y + lower.height / 2);
        await expect.poll(gains).toEqual([]);
        await page.keyboard.press('Control+z');
        await page.keyboard.press('Control+z');
        await expect(clips).toHaveCount(1);

        // Two steps along and two back: what it passed over is as it was.
        const before = (await marked.boundingBox())!;
        await page.keyboard.press('ArrowRight');
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await marked.boundingBox())!.x).toBeGreaterThan(before.x + 1);
        await expect(clips).not.toHaveCount(1);
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowLeft');
        await expect(clips).toHaveCount(1);
        await expect.poll(async () => Math.abs((await marked.boundingBox())!.x - before.x)).toBeLessThan(1);
    });

    test('close to the song, all of it lies in a strip at the foot, and its frame is pulled along', async ({ page }) => {
        await openPaperSketch(page);
        const strip = page.getByRole('scrollbar', { name: 'Where in the song' });
        const field = (await page.locator('.arrangement-scroll').boundingBox())!;
        await page.keyboard.press('Control+0');
        await expect(page.locator('.song-strip')).not.toHaveClass(/is-shown/);
        await page.mouse.move(field.x + field.width / 2, field.y + 60);
        await page.keyboard.down('Control');
        for (let turn = 0; turn < 6; turn++) await page.mouse.wheel(0, -200);
        await page.keyboard.up('Control');
        await expect(strip).toHaveClass(/is-shown/);
        await strip.hover();
        const frame = strip.locator('.song-strip__frame');
        await expect.poll(async () => (await strip.boundingBox())!.height).toBeGreaterThan(40);
        const [all, before] = [(await strip.boundingBox())!, (await frame.boundingBox())!];
        const scrolled = () => page.locator('.arrangement-scroll').evaluate((element) => element.scrollLeft);
        await page.mouse.move(before.x + before.width / 2, before.y + 20);
        await page.mouse.down();
        await page.mouse.move(all.x - 200, before.y + 20, { steps: 6 });
        await page.mouse.up();
        await expect.poll(scrolled).toBe(0);
        // A press beside the frame goes there.
        await page.mouse.click(all.x + all.width - 4, before.y + 20);
        await expect.poll(async () => {
            const { x, width } = (await frame.boundingBox())!;
            return Math.abs(x + width - all.x - all.width);
        }).toBeLessThan(1);
        expect(await scrolled()).toBeGreaterThan(100);
    });

    test('selection undo is separate from object undo', async ({ page }) => {
        await openPaperSketch(page);
        const clips = page.locator('.arrangement-clip');
        await clips.nth(0).click({ position: { x: 24, y: 35 } });
        const firstId = await clips.nth(0).getAttribute('data-clip-id');
        await clips.nth(1).click({ position: { x: 24, y: 35 } });
        await page.keyboard.press('Control+Alt+z');
        await expect(page.locator(`.arrangement-clip[data-clip-id="${firstId}"]`)).toHaveClass(/is-selected/);
        const count = await clips.count();
        await page.keyboard.press('Control+z');
        await expect(clips).toHaveCount(count);
    });
});

test.describe('Wave 7b record flow on the core', () => {
    test('arms an instrument, records routed MIDI, and one undo removes the take', async ({ page }) => {
        await openPaperSketch(page);
        const before = await page.locator('.arrangement-clip').count();
        await laneTool(page, laneHead(page), 'Record into it');
        await page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Record', exact: true }).click();
        /*
         * Arming made the track a keys.in and wired it in (`coreSong.ts`): one
         * key of it, down and up, as the page's keys send it to the engine.
         * The engine stamps the note where its transport is, so the key goes
         * down once the transport has left bar 1 beat 1, and Stop comes after
         * the key is up.
         */
        const keys = (await askEngine(page, 'patch')).map((line) => /^is node (\S+) keys\.in\b/.exec(line)?.[1]).find(Boolean);
        expect(keys).toBeTruthy();
        await expect(page.getByRole('button', { name: /^Playhead at / })).toHaveAccessibleName(/^Playhead at (?!1\.1(\.|$))/, { timeout: 10_000 });
        await askEngine(page, `note ${keys} on 60 0.8`);
        await page.waitForTimeout(400);
        await askEngine(page, `note ${keys} off 60`);
        await page.waitForTimeout(200);
        await page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Stop recording', exact: true }).click();
        await expect(page.locator('.arrangement-clip')).toHaveCount(before + 1);
        await expect(page.locator('.arrangement-track').first().locator('.arrangement-clip[aria-label*="1 notes"]')).toHaveCount(1);
        await page.keyboard.press('Control+z');
        await expect(page.locator('.arrangement-clip')).toHaveCount(before);
    });
});
