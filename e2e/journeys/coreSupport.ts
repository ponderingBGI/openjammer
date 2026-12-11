import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { assertMusicalDuration, type DecodedWav } from '../helpers/audio';
import { onboardingOverlay, settleField, type BootOptions, type OnboardingChoice } from './support';

/**
 * The journeys on the NEW core, in a page: what a browser opens with no
 * `?core=` once the build holds the engine (`public/core-web`, staged by
 * `bun run build:core-web`). Nothing of the old engine runs there; the
 * engine plays in the page's AudioWorklet and keeps the project in the
 * page's files (docs/browser-core.md).
 *
 * The helpers that only read the arrangement and drive the pointer are the
 * same on both engines and come from `support.ts`; what boots the page, and
 * what reads the transport, is here. The old helpers stay as they are, for
 * the old engine's specs, until both go together.
 */
export * from './support';

/** The default page: the engine in the page, when the build holds it. */
export const CORE_PAGE = '/';

/** Whether this build holds the engine for a page. CI stages it (`journeys.yml`, `ci.yml`). */
export const CORE_STAGED = existsSync(join(import.meta.dirname, '..', '..', 'public', 'core-web', 'index.json'));

/** Skip a core spec when the engine is not staged, as `e2e/core-web.spec.ts` does. */
export function needsPageCore(): void {
    test.skip(!CORE_STAGED, 'the engine for a page is not staged: run `bun run build:core-web`');
}

interface PageSession {
    hasSnapshot: boolean;
    patch: { nodes: Map<string, { kind: string; sets: Map<string, string> }> };
    request(line: string): Promise<{ ok: boolean; lines: Array<{ head: string; rest: string }>; reasons?: string[]; gone?: boolean }>;
    edit(lines: string[]): Promise<{ ok: boolean }>;
}

/** Whether the page runs the engine in the page (its audio node is there for a browser test, `webCore.ts`). */
export const onPageCore = (page: Page) => page.evaluate(() => '__ojWebCore' in window).catch(() => false);

/**
 * The engine in a page plays in an AudioWorklet. A browser build with no Web
 * Audio (some Playwright WebKit builds) cannot run it at all; the old
 * engine's specs skip there too.
 */
export async function skipWithoutWebAudio(page: Page): Promise<void> {
    const has = await page.evaluate(() => typeof AudioContext !== 'undefined' && typeof AudioWorkletNode !== 'undefined');
    test.skip(!has, 'this browser build has no Web Audio API, which the engine in a page plays through');
}

/** Wait until the page's engine is up and the project it opened has been read into the canvas. */
export async function pageCoreReady(page: Page): Promise<void> {
    await skipWithoutWebAudio(page);
    // A page that keeps files shows its project's name; one that cannot plays the example unsaved and says so.
    await expect(page.getByTestId('web-project-name').or(page.getByTestId('web-save-pill'))).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => onPageCore(page), { timeout: 30_000, message: 'the page did not start its own engine' }).toBe(true);
    await expect
        .poll(() => page.evaluate(() => (window as unknown as { __ojCore?: { session: PageSession } }).__ojCore?.session.hasSnapshot ?? false).catch(() => false), { timeout: 30_000 })
        .toBe(true);
}

/**
 * Whether this browser lets a page keep its files: the page writes every file
 * through `createWritable` (`webStorage.ts`). Without it the page plays the
 * example unsaved, with the `Not saved` pill, and has no projects to make.
 */
export const pageKeepsFiles = (page: Page) =>
    page.evaluate(() =>
        typeof navigator.storage?.getDirectory === 'function'
        && typeof FileSystemFileHandle !== 'undefined'
        && typeof (FileSystemFileHandle.prototype as unknown as { createWritable?: unknown }).createWritable === 'function');

/**
 * The warning a page that can keep no files gives, once, as it opens the
 * example unsaved (`setSave` in `webCore.ts`, with `opfsStorage`'s reason):
 * expected in such a browser, and in no other. Playwright's WebKit has no
 * `navigator.storage.getDirectory` (the first reason); a browser with it but no
 * `createWritable` gives the second.
 */
export async function noFilesWarnings(page: Page): Promise<RegExp[]> {
    if (await pageKeepsFiles(page)) return [];
    return [/^\[core\] this page cannot save its project: this browser (keeps no files for a page|cannot write a page’s files safely)$/];
}

/**
 * The hint a browser gives when `index.html`'s preload of the Outfit font
 * goes unused, in that browser's own words and only where it is expected:
 *
 * - Chromium and Firefox: on a RELOADED page only. On a first load the page
 *   draws Outfit from the preload and nothing is said. A reload (which is how
 *   the page opens a project, `webCore.ts`) revalidates the preload, but the
 *   face comes from the font the browser already holds in memory, so the
 *   preload goes unused and each says so a few seconds after load. Measured
 *   on Chromium: first load, preload 32 kB and no warning; reload, preload
 *   300 B and the warning.
 * - WebKit: on any load. Playwright's WebKit keeps no page files, so its page
 *   opens no project and never reloads, yet it warns on its first and only
 *   load: it fetches the font twice, once for the preload and once for the
 *   `@font-face` (32,292 B each in a CI trace, `navigation.type` `navigate`),
 *   so the preload it fetched is never the one used.
 */
export async function fontPreloadWarnings(page: Page): Promise<RegExp[]> {
    const browser = page.context().browser()?.browserType().name();
    if (browser === 'webkit') {
        return [/^The resource \S+\/fonts\/outfit-variable\.woff2 was preloaded using link preload but not used within a few seconds from the window's load event\. Please make sure it wasn't preloaded for nothing\.$/];
    }
    const reloaded = await page.evaluate(() => (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type === 'reload');
    if (!reloaded) return [];
    if (browser === 'firefox') {
        return [/^\[JavaScript Warning: "The resource at “\S+\/fonts\/outfit-variable\.woff2” preloaded with link preload was not used within a few seconds\./];
    }
    return [/^The resource \S+\/fonts\/outfit-variable\.woff2 was preloaded using link preload but not used within a few seconds from the window's load event\./];
}

/** Skip a journey about what the page keeps in a browser that lets it keep nothing. */
export async function skipWithoutPageFiles(page: Page): Promise<void> {
    test.skip(!(await pageKeepsFiles(page)), 'this browser cannot write a page\'s files (no createWritable): the page plays unsaved, and this journey is about what it keeps');
}

export interface CoreBootOptions extends BootOptions {
    /**
     * Which project the journey plays in. `empty` (the default) makes a new,
     * empty project first (File ▸ New Project), so the canvas holds only what
     * the journey puts there, as the old engine's empty canvas did; `example`
     * stays on the shipped example a first visit opens, which plays.
     */
    project?: 'empty' | 'example';
}

/**
 * Open the default page on the core, and leave its sound running.
 *
 * By default the first run is pre-answered, as `support.ts`'s `bootApp` does
 * it. On the core the first run never opens over a patch with nodes in it,
 * and a page's first project is the shipped example, so nothing floats over
 * the stage either way. A browser starts a page's sound on a person's first
 * touch: a click on the empty top bar is that touch, and changes nothing.
 */
export async function bootCore(page: Page, options: CoreBootOptions = {}): Promise<void> {
    const { skipOnboarding = true, firstRun = false, project = 'empty' } = options;
    listenForAudioWords(page);
    if (!firstRun) {
        await page.addInitScript(() => {
            try {
                localStorage.setItem('oj-onboarding-v1', JSON.stringify({ exp: 'pro', goal: 'jam', theme: 'light' }));
            } catch {
                /* private mode: the first run does not open on a patch with nodes anyway */
            }
        });
    }
    await page.goto(CORE_PAGE);
    await pageCoreReady(page);
    if (project === 'empty') {
        if (await pageKeepsFiles(page)) await openEmptyCoreProject(page);
        else await emptyThePatch(page);
    }
    if (!skipOnboarding) return;
    await touchPage(page);
}

/** What the browser said about audio, per page, for a touch that did not start it. */
const audioSaid = new WeakMap<Page, string[]>();

/** Keep what the browser says about audio and autoplay from now on, to explain a touch that did not start the sound. */
export function listenForAudioWords(page: Page): void {
    if (audioSaid.has(page)) return;
    const said: string[] = [];
    audioSaid.set(page, said);
    page.on('console', (message) => {
        if (/audio|autoplay|gesture|activation/i.test(message.text()) && said.length < 20) said.push(`${message.type()}: ${message.text()}`);
    });
}

/** A person's first touch: a click on the top bar, where nothing is. It lets the page's sound start. */
export async function touchPage(page: Page): Promise<void> {
    const bar = await page.locator('.oj-topbar').boundingBox();
    if (!bar) throw new Error('No top bar');
    // What the touch was made of, as the page saw it: a touch that does not start the sound says why.
    await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { __ojTouchSeen: string[] }).__ojTouchSeen = seen;
        for (const name of ['pointerdown', 'mousedown', 'pointerup', 'click']) {
            window.addEventListener(name, (event) => {
                const active = (navigator as unknown as { userActivation?: { isActive: boolean } }).userActivation?.isActive;
                seen.push(`${name}${event.isTrusted ? '' : ' (untrusted)'}${'pointerType' in event ? ` ${(event as PointerEvent).pointerType}` : ''} active=${active ?? '?'}`);
            }, { capture: true, once: true });
        }
    });
    await page.mouse.click(bar.x + bar.width * 0.3, bar.y + bar.height / 2);
    try {
        await expect(page.getByTestId('core-audio')).toHaveAttribute('data-state', 'ok', { timeout: 10_000 });
    } catch (error) {
        throw new Error(`the page's sound did not start on a touch: ${JSON.stringify(await whyNoSound(page))}\n${(error as Error).message}`);
    }
}

/** The page's audio as the browser has it: for a touch that did not start the sound. */
async function whyNoSound(page: Page): Promise<Record<string, unknown>> {
    const inPage = await page
        .evaluate(async () => {
            const context = (window as unknown as { __ojWebCore?: { context: AudioContext } }).__ojWebCore?.context;
            const activation = (navigator as unknown as { userActivation?: { hasBeenActive: boolean; isActive: boolean } }).userActivation;
            if (!context) return { context: 'none' };
            const time = context.currentTime;
            await new Promise((resolve) => setTimeout(resolve, 300));
            // As the touch left it, before this asks for it to resume.
            const state = context.state;
            const currentTimeMoved = context.currentTime !== time;
            const resumed = await Promise.race([
                context.resume().then(
                    () => 'resolved',
                    (error: unknown) => `rejected: ${String(error)}`,
                ),
                new Promise<string>((resolve) => setTimeout(() => resolve('pending after 2 s'), 2_000)),
            ]);
            return {
                state,
                currentTimeMoved,
                sampleRate: context.sampleRate,
                baseLatency: context.baseLatency,
                outputLatency: (context as AudioContext & { outputLatency?: number }).outputLatency,
                hasBeenActive: activation?.hasBeenActive,
                touch: (window as unknown as { __ojTouchSeen?: string[] }).__ojTouchSeen,
                resumeNow: resumed,
                stateAfter: context.state,
            };
        })
        .catch((error: unknown) => ({ evaluate: String(error) }));
    return { browser: page.context().browser()?.browserType().name(), ...inPage, said: audioSaid.get(page) ?? 'not listened' };
}

/** The journeys' name for the same boot. */
export async function activateCore(page: Page): Promise<void> {
    await bootCore(page);
}

/** The engine's session in the page, for what only the engine can say. */
export async function askEngine(page: Page, line: string): Promise<string[]> {
    return page.evaluate(async (line) => {
        const session = (window as unknown as { __ojCore?: { session: PageSession } }).__ojCore?.session;
        if (!session) throw new Error('no engine session in this page');
        const answer = await session.request(line);
        // A refusal or a session gone is no answer: its lines (none, or some) must not read as one.
        if (!answer.ok) throw new Error(`the engine did not answer \`${line}\`: ${(answer.reasons ?? []).join('; ') || (answer.gone ? 'the session is gone' : 'refused')}`);
        return answer.lines.map((l) => `${l.head} ${l.rest}`);
    }, line);
}

/**
 * Wait until every song edit the page has queued is answered by the engine
 * and, in a page that keeps files, every edit the engine kept is on disk: a
 * barrier before a reload, or before reading the song the engine holds. It
 * fails on an edit the engine refused. A test hook of the page
 * (`__ojWebCore.saved`, `webCore.ts`), as `__ojWebCore` is.
 */
export async function editsSaved(page: Page): Promise<void> {
    const saved = await page.evaluate(() => (window as unknown as { __ojWebCore: { saved(): Promise<{ refused: string[]; written: boolean | null; why?: string }> } }).__ojWebCore.saved());
    expect(saved.refused, 'the engine refused none of the song edits').toEqual([]);
    expect(saved.why, 'the engine answered').toBeUndefined();
    if (saved.written !== null) expect(saved.written, 'every edit the engine kept is on disk').toBe(true);
}

/** How many tracks the song in the engine holds. */
export async function engineTrackCount(page: Page): Promise<number> {
    return (await askEngine(page, 'song')).filter((l) => /\bnode \S+ track( |$)/.test(l)).length;
}

/** Open the arrangement from the canvas and start one of the starters, on the core. */
export async function openCoreStarter(page: Page, starter: 'Paper Sketch' | 'First Light' = 'Paper Sketch'): Promise<void> {
    await bootCore(page);
    await showArrangement(page);
    await page.getByRole('button', { name: new RegExp(`start from '${starter}'`, 'i') }).click();
    await expect(page.locator('.arrangement-track')).not.toHaveCount(0);
    // The song is the engine's: wait until it holds what the page shows.
    await waitForSongBound(page, 20_000);
}

/** The same, under the name the T-list uses, settled for geometry. */
export async function openCorePaperSketch(page: Page, starter: 'Paper Sketch' | 'First Light' = 'Paper Sketch'): Promise<void> {
    await openCoreStarter(page, starter);
    await expect(page.locator('.arrangement-clip')).not.toHaveCount(0);
    await settleField(page);
}

/** Show a surface from the switch in the top bar, and wait until it is the one shown. */
async function showSurface(page: Page, name: RegExp, root: 'arrangement' | 'canvas'): Promise<void> {
    const tab = page.getByRole('tablist', { name: 'Editing surface' }).getByRole('tab', { name });
    if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
    await expect(tab).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator(`[data-surface-root="${root}"]`)).toBeVisible();
    await expect(page.locator(`[data-surface-root="${root}"]`)).not.toHaveAttribute('inert');
}

/** Show the arrangement, from the surface switch in the top bar. */
export async function showArrangement(page: Page): Promise<void> {
    await showSurface(page, /Arrangement/, 'arrangement');
}

/** Show the canvas, from the same switch. */
export async function showCanvas(page: Page): Promise<void> {
    await showSurface(page, /^Canvas$/, 'canvas');
}

/**
 * How far the core has got with the page's arrangement: the tracks it shows,
 * how many of them play a node of the patch (the voice the core makes for
 * each, `coreSong.ts`), and how many tracks the engine's song holds. `held`
 * is asked of the engine (which reads out the whole song) only once every
 * track is bound, or when `ask` is set; otherwise it is `null`.
 */
export interface SongProgress { shown: number; bound: number; held: number | null }

export async function songProgress(page: Page, options: { ask?: boolean } = {}): Promise<SongProgress> {
    const { shown, bound } = await page.evaluate(() => {
        const api = (window as unknown as { __openjammerE2E: { snapshot(): { tracks: Array<{ ref: string }> } | null } }).__openjammerE2E;
        const nodes = (window as unknown as { __ojCore?: { session: PageSession } }).__ojCore?.session.patch.nodes;
        const tracks = api.snapshot()?.tracks ?? [];
        return { shown: tracks.length, bound: tracks.filter((track) => nodes?.has(track.ref) ?? false).length };
    });
    const held = options.ask || (shown > 0 && bound === shown) ? await engineTrackCount(page) : null;
    return { shown, bound, held };
}

const isBound = (progress: SongProgress) => progress.shown > 0 && progress.bound === progress.shown && progress.held === progress.shown;

/**
 * Whether the core has bound every track of the page's arrangement: the
 * engine's song holds as many tracks, and each track plays a node of the
 * patch.
 */
export async function songBound(page: Page): Promise<boolean> {
    return isBound(await songProgress(page));
}

/** What {@link beforeDeadline} gives for work not done in its time. */
const LATE = Symbol('late');

/**
 * `work`, or {@link LATE} if it is not done in `ms`. A look at the page has
 * no timer of its own (`page.evaluate`, and a request to the engine, wait as
 * long as the page does), so a wait with a deadline races each against it.
 * Work left behind may still fail; nobody waits for it.
 */
async function beforeDeadline<T>(work: Promise<T>, ms: number): Promise<T | typeof LATE> {
    work.catch(() => {});
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), Math.max(0, ms)); });
    try {
        return await Promise.race([work, late]);
    } finally {
        clearTimeout(timer);
    }
}

/** How long, past its deadline, a failed wait may still ask the engine how far it got. */
const DIAGNOSIS_MS = 2_000;

/**
 * Wait, at most `within` ms, until the core has bound every track
 * ({@link songBound}), and answer how long it took. If it does not, the
 * failure says how far the core got: the tracks whose nodes the patch holds,
 * and the tracks the engine's song holds. Each look at the page is raced
 * against the deadline, so a look that never answers ends the wait in time
 * with that word; a song bound only after `within` is a failure too; and
 * asking the engine for the failure's numbers takes at most
 * {@link DIAGNOSIS_MS} more.
 */
export async function waitForSongBound(page: Page, within: number): Promise<number> {
    const started = Date.now();
    const left = () => within - (Date.now() - started);
    const pauses = [100, 250, 500];
    let last: SongProgress = { shown: 0, bound: 0, held: null };
    let error: unknown = null;
    let late = '';
    for (let i = 0; ; i++) {
        try {
            const look = await beforeDeadline(songProgress(page), left());
            if (look === LATE) {
                late = ' (a look at the page was still unanswered at the deadline)';
                break;
            }
            last = look;
            error = null;
            if (isBound(last)) {
                const took = Date.now() - started;
                if (took <= within) return took;
                late = ` (it held them ${(took / 1000).toFixed(1)} s after the wait began, past the deadline)`;
                break;
            }
        } catch (thrown) {
            // A page that is opening a project has no session yet: ask again.
            error = thrown;
        }
        if (left() <= 0) break;
        await page.waitForTimeout(Math.min(pauses[i] ?? 1000, left()));
    }
    const asked = last.held ?? await beforeDeadline(engineTrackCount(page).catch(() => null), DIAGNOSIS_MS);
    const held = asked === LATE ? null : asked;
    const why = error ? ` (the last look failed: ${error instanceof Error ? error.message : String(error)})` : '';
    throw new Error(`the engine did not hold the page's ${last.shown} tracks within ${within / 1000} s: `
        + `${last.bound} of ${last.shown} tracks had their nodes in the patch, `
        + `and the song in the engine held ${held ?? 'an unknown number of'} tracks${late}${why}`);
}

/**
 * Put one of the arrangement fixtures on the core. The fixture is set on the
 * page's arrangement, which writes it into the engine's song as any edit is
 * written; the spec then waits (at most `within` ms) until the core has bound
 * every track, so the arrangement it reads is the one the core holds.
 */
export async function loadCoreFixture(
    page: Page,
    name: 'denseEdit' | 'firstLight' | 'hundredTracks' | 'pathological',
    options: { bound?: boolean; within?: number } = {},
): Promise<void> {
    await bootCore(page);
    await page.evaluate((fixture) => (window as unknown as { __openjammerE2E: { setFixture(name: string): void } }).__openjammerE2E.setFixture(fixture), name);
    await showArrangement(page);
    await expect(page.locator('.arrangement-track')).not.toHaveCount(0);
    // `bound: false` is for a spec about the page alone, which does not wait for
    // the engine to hold the song (it measures the page while the engine builds it).
    if (options.bound !== false) await waitForSongBound(page, options.within ?? 30_000);
}

/**
 * The first run on the core: it opens only over an empty patch, so a new
 * visitor reaches it from a new, empty project (File ▸ New Project), which
 * the page opens as it opens any project.
 */
export async function openEmptyCoreProject(page: Page): Promise<void> {
    const before = await page.evaluate(() => performance.timeOrigin);
    await page.locator('.oj-topbar').getByText('File', { exact: true }).click();
    await page.getByRole('menuitem', { name: /^New Project/ }).click();
    // Opening a project is a reload of the page (docs/browser-core.md).
    await expect.poll(() => page.evaluate(() => performance.timeOrigin).catch(() => before), { timeout: 30_000 }).not.toBe(before);
    await pageCoreReady(page);
    await expect
        .poll(() => page.evaluate(() => (window as unknown as { __ojCore: { session: PageSession } }).__ojCore.session.patch.nodes.size).catch(() => -1))
        .toBe(0);
}

/**
 * In a browser that keeps no files there are no projects to make: the
 * example's nodes are taken out instead, through the engine's session, so the
 * canvas is as empty as a new project's.
 */
async function emptyThePatch(page: Page): Promise<void> {
    await page.evaluate(async () => {
        const session = (window as unknown as { __ojCore: { session: PageSession } }).__ojCore.session;
        const ids = [...session.patch.nodes.keys()];
        if (ids.length) await session.edit(ids.map((id) => `del ${id}`));
    });
    await expect
        .poll(() => page.evaluate(() => (window as unknown as { __ojCore: { session: PageSession } }).__ojCore.session.patch.nodes.size))
        .toBe(0);
}

/** A genuinely new visitor on the core, on an empty project, the first run up. */
export async function bootCoreFirstRun(page: Page): Promise<void> {
    listenForAudioWords(page);
    await page.goto(CORE_PAGE);
    await pageCoreReady(page);
    // The first run opens over an empty project, which a page that keeps no files cannot make.
    await skipWithoutPageFiles(page);
    await openEmptyCoreProject(page);
    await expect(onboardingOverlay(page)).toHaveCount(1, { timeout: 30_000 });
}

/**
 * Walk the real first run to the end, pointer-first, and wait for its rig to
 * land in the engine's patch (the canvas shows the patch's nodes). The old
 * engine's helper waits for its own canvas instead.
 */
export async function completeOnboarding(page: Page, choice: OnboardingChoice = {}): Promise<void> {
    const { exp = 'Years of it', goal = 'Build a beat', theme = 'light' } = choice;
    await expect(onboardingOverlay(page)).toHaveCount(1);
    await page.getByRole('button', { name: exp, exact: false }).click();
    await page.getByRole('button', { name: goal, exact: false }).click();
    await page.locator(`.ob-swatch--${theme}`).click();
    await expect(page.locator('.ob-card')).toHaveCount(0);
    await expect(page.locator('[data-canvas-node-root]')).not.toHaveCount(0, { timeout: 30_000 });
}

/**
 * The transport on the core says Pause while it rolls (it parks where it
 * stands, `TransportPillHost`); the old engine said Stop.
 */
export async function isRolling(page: Page): Promise<boolean> {
    return (await page.locator('.oj-transport__play').getAttribute('aria-label')) === 'Pause';
}

/**
 * A file the core rendered of a song `songSeconds` long at `bpm`: the song,
 * then the automatic tail (`oj-render`), which ends once the sound past the
 * song has gone quiet. It is never longer than the old engine's fixed
 * four-beat tail, and the song itself is never cut.
 */
export function assertCoreSongLength(wav: DecodedWav, songSeconds: number, bpm: number): void {
    const fourBeats = (4 * 60) / bpm;
    expect(wav.durationSeconds).toBeGreaterThanOrEqual(songSeconds - 0.01);
    assertMusicalDuration(wav, songSeconds + fourBeats / 2, fourBeats / 2 + 0.2);
}

/** How loud the engine's node plays now: the RMS of a few blocks, read off an analyser beside it (as `e2e/core-web.spec.ts`). */
export function loudness(page: Page): Promise<number> {
    return page.evaluate(async () => {
        const web = (window as unknown as { __ojWebCore: { context: AudioContext; node: AudioWorkletNode } }).__ojWebCore;
        const probe = web as unknown as { analyser?: AnalyserNode };
        if (!probe.analyser) {
            probe.analyser = web.context.createAnalyser();
            probe.analyser.fftSize = 2048;
            web.node.connect(probe.analyser);
        }
        const samples = new Float32Array(2048);
        let most = 0;
        for (let i = 0; i < 5; i++) {
            await new Promise((resolve) => setTimeout(resolve, 60));
            probe.analyser.getFloatTimeDomainData(samples);
            most = Math.max(most, Math.sqrt(samples.reduce((sum, s) => sum + s * s, 0) / samples.length));
        }
        return most;
    });
}
