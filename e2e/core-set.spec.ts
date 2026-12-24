import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { engineEnv, OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * A set of songs in the desktop app's page. The engine is the real `oj`, which
 * goes from one patch to the next in one process; the app is a stand-in bridge
 * (`window.__TAURI__`) that knows the projects and, as the app does, says the
 * new patch and its door once the engine plays it, so the page follows.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

const SONGS = ['Dawn', 'Noon', 'Dusk'];
/** A song with a transport at 480 beats a minute: a line of eight bars is four seconds. */
const PATCH = 'node t ctl.transport bpm=480 autoplay=0\nnode click audio.click\nnode out audio.out\nwire click.audio -> out.audio\n';

let engine: ChildProcess | null = null;

test.afterEach(() => {
    engine?.kill();
    engine = null;
});

const door = (patch: string) => (existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim().split(/\s+/) : []);

async function open(page: Page, dir: string, more: (song: string) => string = () => ''): Promise<string[]> {
    mkdirSync(dir, { recursive: true });
    const patches = SONGS.map((name) => join(dir, `${name}.oj`));
    patches.forEach((patch, at) => writeFileSync(patch, PATCH + more(SONGS[at]!)));
    engine = spawn(OJ!, ['serve', patches[0]!, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore', env: engineEnv({ OJ_STORE: '' }) });
    await expect.poll(() => door(patches[0]!).length, { timeout: 20_000 }).toBe(2);
    let served = patches[0]!;
    // The real app hears this from the engine; here the page's own words are listened to.
    await page.exposeFunction('__status', (says?: string) => {
        if (says) served = says;
        const [url, word] = door(served);
        return { state: 'running', patch: served, door: { url, word }, pid: 1, restarts: 0 };
    });
    await page.addInitScript((projects: Array<{ name: string; patch: string }>) => {
        const w = window as unknown as { __status: (says?: string) => Promise<unknown> };
        let tell: (e: unknown) => void = () => {};
        const Real = window.WebSocket;
        window.WebSocket = class extends Real {
            constructor(url: string | URL, protocols?: string | string[]) {
                super(url, protocols);
                // The engine's: the page looks for other programs too, which do not answer.
                this.addEventListener('open', () => Object.assign(window, { __say: (line: string) => this.dispatchEvent(new MessageEvent('message', { data: line })) }));
                this.addEventListener('message', (event: MessageEvent) => {
                    const on = typeof event.data === 'string' && /^next on "(.*?)"/.exec(event.data);
                    if (on) void w.__status(on[1]).then((payload) => tell({ payload }));
                });
            }
        };
        const invoke = async (command: string) => {
            if (command === 'core_engine_status') return w.__status();
            if (command === 'core_projects') return { recent: projects, default: '' };
            return command === 'core_plugin_list' ? [] : null;
        };
        const listen = async (event: string, heard: (e: unknown) => void) => {
            if (event === 'core-engine') tell = heard;
            return () => {};
        };
        Object.assign(window, { __TAURI__: { core: { invoke }, event: { listen } } });
    }, SONGS.map((name, at) => ({ name, patch: patches[at]! })));
    await page.goto('/?core=1&desktop=1');
    await expect(page.locator('[data-canvas-node-root="click"]')).toBeVisible({ timeout: 30_000 });
    return patches;
}

const name = (page: Page) => page.getByTestId('set-name');
const next = (page: Page) => page.getByTestId('set-next');

// A short name: a socket's path has room for a hundred letters.
test('a set', async ({ page }, testInfo) => {
    await open(page, testInfo.outputPath('s'));
    await name(page).click();
    await expect(next(page)).toHaveCount(0);
    for (const song of ['Dusk', 'Noon']) await page.getByTestId('set-add').filter({ hasText: song }).click();
    const songs = page.getByTestId('set-song');
    await expect(songs).toHaveText(['Dawn', 'Dusk', 'Noon']);
    // Dragged into order: the last one goes before the one in the middle.
    const [from, to] = [await songs.nth(2).boundingBox(), await songs.nth(1).boundingBox()];
    await page.mouse.move(from!.x + 40, from!.y + from!.height / 2);
    await page.mouse.down();
    await page.mouse.move(to!.x + 40, to!.y + to!.height / 2, { steps: 6 });
    await page.mouse.up();
    await expect(songs).toHaveText(['Dawn', 'Noon', 'Dusk']);
    await expect(next(page)).toHaveText('Noon');
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });
    await page.screenshot({ path: testInfo.outputPath('set-open.png') });
    await page.keyboard.press('Escape');

    // Nothing plays: a pedal's key goes on at once.
    await page.keyboard.press('PageDown');
    await expect(name(page)).toHaveText('Noon', { timeout: 15_000 });
    await expect(next(page)).toHaveText('Dusk');
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });

    // While the song plays the next one waits for its line; a second press calls it off.
    await page.keyboard.press('Space');
    await expect(page.getByRole('button', { name: 'Pause' }).or(page.getByRole('button', { name: 'Stop', exact: true })).first()).toBeVisible();
    await page.keyboard.press('PageDown');
    await expect(next(page)).toHaveClass(/is-waits/);
    await page.keyboard.press('PageDown');
    await expect(next(page)).toHaveClass(/is-ready/);
    await page.waitForTimeout(4_500);
    await expect(name(page)).toHaveText('Noon');
    await next(page).click();
    await expect(next(page)).toHaveClass(/is-waits/);
    await page.screenshot({ path: testInfo.outputPath('set-waits.png') });
    await expect(name(page)).toHaveText('Dusk', { timeout: 15_000 });
    await expect(next(page)).toHaveCount(0);

    // Back again, which nothing had made ready.
    await page.keyboard.press('PageUp');
    await expect(name(page)).toHaveText('Noon', { timeout: 20_000 });
});

// Pressed again as a song comes, which is as its page takes the place of the one before.
test('a skip', async ({ page }, testInfo) => {
    await open(page, testInfo.outputPath('q'));
    await name(page).click();
    for (const song of ['Noon', 'Dusk']) await page.getByTestId('set-add').filter({ hasText: song }).click();
    await page.keyboard.press('Escape');
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });
    // As the name changes, the page of the song before is still there.
    await page.evaluate(() => new MutationObserver((_, seen) => {
        if (document.querySelector('[data-testid="set-name"]')?.textContent !== 'Noon') return;
        seen.disconnect();
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'PageDown', code: 'PageDown' }));
    }).observe(document.body, { subtree: true, childList: true, characterData: true }));
    // Each page holds the picture of the one before, and lets go of it once its song is drawn.
    await page.addInitScript(() => addEventListener('pagereveal', (event) => Object.assign(window, { __held: (event as Event & { viewTransition: unknown }).viewTransition !== null })));
    await page.keyboard.press('PageDown');
    await expect(name(page)).toHaveText('Dusk', { timeout: 20_000 });
    expect(await page.evaluate(() => (window as unknown as { __held?: boolean }).__held)).toBe(true);
    await expect(page.locator('[data-canvas-node-root="click"]')).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.getAnimations().some(({ effect }) => (effect as KeyframeEffect).pseudoElement?.startsWith('::view-transition'))), { timeout: 2000 }).toBe(false);

    // Where the desktop app says that its window can hold none, none is asked for.
    await page.addInitScript(() => Object.assign(window, { __ojHoldsNoPicture: true }));
    await page.reload();
    await expect(name(page)).toHaveText('Dusk', { timeout: 20_000 });
    await page.keyboard.press('PageUp');
    await expect(name(page)).toHaveText('Noon', { timeout: 20_000 });
    expect(await page.evaluate(() => (window as unknown as { __held?: boolean }).__held)).toBe(false);
});

// Noon has no words: the canvas is seen there, and the words again in the song after it.
test('words', async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await open(page, testInfo.outputPath('w'), (song) => (song === 'Noon' ? '' : `node words text.lyrics lyrics="${song} is here\\nand it stays a while"\n`));
    await name(page).click();
    for (const song of ['Noon', 'Dusk']) await page.getByTestId('set-add').filter({ hasText: song }).click();
    await page.keyboard.press('Escape');
    await page.locator('[data-canvas-node-root="words"]').hover();
    await page.keyboard.press('e');
    await expect(page.locator('.words__line[data-lit]')).toHaveText('Dawn is here');
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });
    await page.screenshot({ path: testInfo.outputPath('words.png') });
    await page.keyboard.press('PageDown');
    await expect(name(page)).toHaveText('Noon', { timeout: 15_000 });
    await expect(page.locator('[data-canvas-node-root="click"]')).toBeVisible();
    await expect(page.locator('.words')).toHaveCount(0);
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });
    await page.keyboard.press('PageDown');
    await expect(name(page)).toHaveText('Dusk', { timeout: 15_000 });
    await expect(page.locator('.words__line[data-lit]')).toHaveText('Dusk is here');

    // Left by hand, they stay closed.
    await page.keyboard.press('Escape');
    await expect(page.locator('.words')).toHaveCount(0);
    await page.keyboard.press('PageUp');
    await expect(name(page)).toHaveText('Noon', { timeout: 20_000 });
    await page.keyboard.press('PageUp');
    await expect(name(page)).toHaveText('Dawn', { timeout: 20_000 });
    await expect(page.locator('[data-canvas-node-root="words"]')).toBeVisible();
    await expect(page.locator('.words')).toHaveCount(0);
});

// The camera's way to a song is the engine's: it goes there as the song comes, and back when it does not.
test('a table', async ({ page }, testInfo) => {
    const patches = await open(page, testInfo.outputPath('t'));
    const sheet = (song: string) => page.locator('.songs__all .song-sheet').and(page.getByRole('button', { name: song, exact: true }));
    const lie = () => page.locator('.songs__all .song-sheet').evaluateAll((sheets) => sheets.map((one) => one.getAttribute('aria-label')).join(' '));
    /** How near the camera is: 1 before the table, much more inside a sheet. */
    const near = () => page.locator('.songs__world').evaluate((world) => new DOMMatrix(getComputedStyle(world).transform).a);
    await name(page).click();
    await page.getByTestId('set-add').filter({ hasText: 'Noon' }).click();
    await page.keyboard.press('Escape');
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });
    await page.keyboard.press('q');
    await expect(sheet('Dusk')).toBeVisible();
    await expect.poll(near).toBe(1);

    // Its folder is gone: that is said, and the table is there again.
    unlinkSync(patches[2]!);
    await sheet('Dusk').click();
    await expect(page.getByText('The project could not be opened')).toBeVisible({ timeout: 10_000 });
    await expect.poll(near).toBe(1);
    await expect(page.locator('.song-sheet.is-held')).toHaveCount(0);

    // While the song plays the one of the set waits for its line, before the table; a second press calls it off.
    await page.keyboard.press('Space');
    await page.waitForTimeout(300);
    await sheet('Noon').click();
    await expect(sheet('Noon')).toHaveClass(/is-held/);
    await expect.poll(() => page.evaluate(() => document.querySelector('[data-testid="set-next"]')?.className ?? '')).toMatch(/is-waits/);
    expect(await near()).toBe(1);
    await page.waitForTimeout(600);
    await sheet('Noon').click();
    await expect(page.locator('.song-sheet.is-held')).toHaveCount(0);
    await page.waitForTimeout(4_500);
    expect([await near(), await lie()]).toEqual([1, 'Dawn Noon Dusk']);

    // Then it comes: the way into it is one zoom, and the sheets lie still under it.
    await page.exposeFunction('__saw', (was: { near: number; lie: string }) => { saw.push(was); });
    const saw: { near: number; lie: string }[] = [];
    await page.evaluate(() => {
        const look = () => {
            const world = document.querySelector('.songs__world');
            if (world) void (window as unknown as { __saw(was: unknown): Promise<void> }).__saw({ near: new DOMMatrix(getComputedStyle(world).transform).a, lie: [...document.querySelectorAll('.songs__all .song-sheet')].map((one) => one.getAttribute('aria-label')).join(' ') });
            requestAnimationFrame(look);
        };
        look();
    });
    await sheet('Noon').click();
    await expect(name(page)).toHaveText('Noon', { timeout: 15_000 });
    await expect(page.locator('.songs')).toHaveCount(0);
    expect(new Set(saw.map((was) => was.lie))).toEqual(new Set(['Dawn Noon Dusk']));
    expect(Math.max(...saw.map((was) => was.near))).toBeGreaterThan(2);
});

test('a pad', async ({ page }, testInfo) => {
    await open(page, testInfo.outputPath('p'));
    // What the engine would say of a controller: there is none here.
    const says = async (...lines: string[]) => {
        await page.waitForFunction(() => '__say' in window);
        await page.evaluate((said) => said.forEach((line) => (window as unknown as { __say(line: string): void }).__say(line)), lines);
    };
    // Hit and let go of in one go: the hit may bring the next song.
    const pad = () => says('heard "Minilab3 MIDI" 99 28 5a', 'heard "Minilab3 MIDI" 89 28 00');
    await name(page).click();
    for (const song of ['Noon', 'Dusk']) await page.getByTestId('set-add').filter({ hasText: song }).click();
    await page.keyboard.press('Escape');
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });
    await says('midi opened 1 "Minilab3 MIDI"');
    await expect(page.getByRole('group', { name: 'Arturia MiniLab 3' })).toBeVisible({ timeout: 10_000 });

    // Held while pad 5 is hit, the button is the pad's: to let go of it changes no song.
    await next(page).hover();
    await page.mouse.down();
    await pad();
    await page.waitForTimeout(150);
    await page.mouse.up();
    await page.mouse.move(5, 300);
    await next(page).hover();
    await expect(page.getByRole('tooltip', { includeHidden: true })).toContainText('Pad 5');
    await page.screenshot({ path: testInfo.outputPath('pad.png') });
    await expect(name(page)).toHaveText('Dawn');

    // It goes on, also in a song that has never seen the controller.
    await pad();
    await expect(name(page)).toHaveText('Noon', { timeout: 15_000 });
    await expect(next(page)).toHaveClass(/is-ready/, { timeout: 15_000 });
    await says('midi here 1 "Minilab3 MIDI"');
    await pad();
    await expect(name(page)).toHaveText('Dusk', { timeout: 15_000 });

    // Let go of in one song, it stays so when the page is loaded again.
    await page.keyboard.press('PageUp');
    await expect(name(page)).toHaveText('Noon', { timeout: 15_000 });
    const named = async (has: boolean) => {
        await page.mouse.move(5, 300);
        await next(page).hover();
        const hint = page.getByRole('tooltip', { includeHidden: true });
        await (has ? expect(hint).toContainText('Pad 5') : expect(hint).not.toContainText('Pad 5'));
    };
    // Said again until it is heard: the engine, which has no controller, may say so after it.
    await expect(async () => {
        await says('midi opened 1 "Minilab3 MIDI"');
        await expect(page.getByRole('group', { name: 'Arturia MiniLab 3', exact: true })).toBeVisible({ timeout: 500 });
    }).toPass({ timeout: 15_000 });
    await named(true);
    await page.mouse.down();
    await pad();
    await page.waitForTimeout(150);
    await page.mouse.up();
    await named(false);
    await page.reload();
    await expect(name(page)).toHaveText('Noon', { timeout: 15_000 });
    await says('midi here 1 "Minilab3 MIDI"');
    await page.waitForTimeout(500);
    await named(false);
});
