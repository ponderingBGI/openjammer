import { expect, type Download, type Locator, type Page } from '@playwright/test';

/** The songs a spec can put on the timeline (`src/test/e2eBridge.ts`). */
export type SongFixture = 'denseEdit' | 'firstLight' | 'hundredTracks' | 'paperSketch' | 'pathological';

/** Whether the dock is up, as the page says it to a screen reader. */
const dockShut = (page: Page) => page.locator('[data-surface-root="arrangement"]').evaluateAll((rooms) => rooms.every((room) => room.hasAttribute('hidden') || room.hasAttribute('inert')));

/** The timeline up, and the hands in it. `Tab` opens it wherever the focus is. */
export async function showTimeline(page: Page): Promise<void> {
    if (await dockShut(page)) await page.keyboard.press('Tab');
    const timeline = page.locator('[data-surface-root="arrangement"]');
    await expect(timeline).toBeVisible();
    await expect(timeline).not.toHaveAttribute('inert');
    await timeline.focus();
    await dockAtRest(page);
}

/** The timeline pulled up as far as it goes, by its edge: room for a song of many tracks. */
export async function raiseTimeline(page: Page): Promise<void> {
    await showTimeline(page);
    const grip = page.getByRole('button', { name: 'Timeline', exact: true });
    await pointerDrag(page, grip, 0, 40 - (await grip.boundingBox())!.y);
    await dockAtRest(page);
    expect((await grip.boundingBox())!.y, 'the dock went up with its edge').toBeLessThan(60);
    await page.locator('[data-surface-root="arrangement"]').focus();
}

/** The timeline a third of the window high, as it stands beside the canvas. */
export async function lowerTimeline(page: Page): Promise<void> {
    const grip = (await page.getByRole('button', { name: 'Timeline', exact: true }).boundingBox())!;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, page.viewportSize()!.height * 0.65, { steps: 12 });
    // Held a moment before it is let go: a dock let go while it moves flies on, and shuts.
    await page.waitForTimeout(120);
    await page.mouse.up();
    await dockAtRest(page);
}

/** The timeline away, so the whole canvas is free. */
export async function hideTimeline(page: Page): Promise<void> {
    if (!(await dockShut(page))) await page.keyboard.press('Tab');
    await expect(page.locator('[data-surface-root="arrangement"]')).toBeHidden();
    await dockAtRest(page);
}

/**
 * Wait until the dock stands still: a press on something that is moving misses.
 * Counted in frames the page has drawn, not in time: a browser that draws
 * slowly (WebKit without a graphics card) shows the same place twice in 80 ms
 * while the dock is still on its way.
 */
async function dockAtRest(page: Page): Promise<void> {
    await page.evaluate(() => new Promise<void>((resolve) => {
        const edge = document.querySelector<HTMLElement>('.oj-dock-edge')!;
        let last = '';
        let still = 0;
        const look = () => {
            const now = edge.style.getPropertyValue('--oj-dock-rise');
            still = now === last ? still + 1 : 0;
            last = now;
            if (still >= 5) resolve();
            else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    }));
}

export async function pointerDrag(page: Page, locator: Locator, deltaX: number, deltaY = 0, modifiers: readonly ('Alt' | 'Control' | 'Shift')[] = []): Promise<void> {
    const box = await locator.boundingBox();
    if (!box) throw new Error('Gesture target has no layout box');
    const x = box.x + Math.min(Math.max(8, box.width * 0.4), Math.max(8, box.width - 8));
    const y = box.y + box.height / 2;
    for (const modifier of modifiers) await page.keyboard.down(modifier);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + deltaX, y + deltaY, { steps: 12 });
    await page.mouse.up();
    for (const modifier of [...modifiers].reverse()) await page.keyboard.up(modifier);
}

export async function downloadBytes(download: Download): Promise<ArrayBuffer> {
    const stream = await download.createReadStream();
    const chunks: Uint8Array[] = [];
    for await (const chunk of stream) chunks.push(Uint8Array.from(chunk));
    const length = chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const chunk of chunks) { bytes.set(chunk, at); at += chunk.length; }
    return bytes.buffer;
}

export async function exportSong(page: Page, timeout = 150_000): Promise<ArrayBuffer> {
    await page.getByRole('button', { name: 'Export song', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Export song' });
    const pending = page.waitForEvent('download', { timeout });
    await dialog.getByRole('button', { name: 'Export song' }).click();
    return downloadBytes(await pending);
}

export async function snapshot(page: Page): Promise<unknown> {
    // `page.reload()` resolves at the document load event, which may precede
    // evaluation of a production ESM graph containing async WASM chunks. Wait
    // for the automation boundary itself instead of racing module startup.
    await page.waitForFunction(() => (
        typeof (window as unknown as { __openjammerE2E?: { snapshot?: unknown } })
            .__openjammerE2E?.snapshot === 'function'
    ));
    return page.evaluate(() => (window as unknown as { __openjammerE2E: { snapshot(): unknown } }).__openjammerE2E.snapshot());
}

/* ────────────────────────────────────────────────────────────────────────────
 * W6-E2E — helpers for the §11 T-list.
 *
 * Everything below is ADDITIVE. It exists because the T-list drives the
 * arrangement through real pointer streams and then reads the DOCUMENT, and
 * both halves of that need one vocabulary the specs can share. The selectors
 * and the gesture shapes are ones an earlier
 * headless harness already proved; keep them here, in one place.
 * ──────────────────────────────────────────────────────────────────────────── */

/** The three shapes the arrangement's automation boundary hands back. */
export interface HistorySummary { cursor: number; entries: number; scopes: string[] }
export interface SelectionSummary {
    clipIds: string[];
    noteIds: string[];
    trackIds: string[];
    sectionIds: string[];
    automationPointIds: string[];
    timeRange: { fromTick: number; toTick: number; trackIds: string[] } | null;
}
export interface LoggedVerb { domain: string; verb: { kind: string; [key: string]: unknown } }

type BridgeMethod = 'snapshot' | 'history' | 'selection' | 'verbLog' | 'setFixture' | 'ask';

/** One call into `window.__openjammerE2E`, waiting for the boundary to exist. */
export async function bridge<T>(page: Page, method: BridgeMethod, arg?: unknown): Promise<T> {
    await page.waitForFunction(() => typeof (window as unknown as { __openjammerE2E?: unknown }).__openjammerE2E === 'object');
    return page.evaluate(({ method, arg }) => {
        const api = (window as unknown as { __openjammerE2E: Record<string, (...args: unknown[]) => unknown> }).__openjammerE2E;
        return api[method]!(...(arg === undefined ? [] : [arg])) as T;
    }, { method, arg }) as Promise<T>;
}

export const historyOf = (page: Page) => bridge<HistorySummary>(page, 'history');
export const selectionOf = (page: Page) => bridge<SelectionSummary>(page, 'selection');
export const verbLogOf = (page: Page) => bridge<LoggedVerb[]>(page, 'verbLog');

/** `history().cursor` — the number of committed, undoable steps. */
export async function historyLength(page: Page): Promise<number> {
    return (await historyOf(page)).cursor;
}

/** The document as a stable string, for the spec's byte-identical assertions. */
export async function documentJson(page: Page): Promise<string> {
    return JSON.stringify(await snapshot(page));
}

/**
 * Wait until the surface's entry animation is over and the field's geometry has
 * stopped moving.
 *
 * This is not politeness, it is correctness. `.surface-transition-in` animates
 * `transform: scale(1.015) → scale(1)` over 180ms after a 60ms delay
 * (`ArrangementSurface.css`), and `getBoundingClientRect` reports the SCALED
 * box. Measuring mid-animation gives a header right edge of 197.04px instead of
 * 200 — exactly `200 / 1.015` — and every `pxPerTick` derived from it is 1.5%
 * short. A test that captures `fieldMetrics` early and asserts pixel geometry
 * late then fails by ~4px on a surface that is in fact pixel-perfect.
 *
 * The same class of bug bites AFTER a zoom, where the scale and the scroll are
 * written on different frames: read in between and you get the new `pxPerTick`
 * with the old `scrollLeft`, which puts the anchor tick 329px from where it
 * really is on a surface whose anchoring is in fact correct to 0.15px.
 *
 * So: wait for every animation on the visible surface to finish, then require
 * the WHOLE field signature (the header edge, how high the dock is, the scale
 * and the scroll offset together) to agree over frames the page has drawn.
 */
export async function settleField(page: Page): Promise<void> {
    await page.waitForFunction(() => {
        const surface = document.querySelector('[data-surface-root]:not([data-surface-root="canvas"]):not([hidden])');
        if (!surface) return false;
        return surface
            .getAnimations({ subtree: true })
            .every((animation) => animation.playState === 'finished' || animation.playState === 'idle');
    });
    const settled = await page.evaluate(() => new Promise<boolean>((resolve) => {
        const round = (value: number) => Math.round(value * 100) / 100;
        const signature = () => {
            const header = document.querySelector<HTMLElement>('.arrangement-track__header');
            const clip = document.querySelector<HTMLElement>('.arrangement-clip');
            const scroll = document.querySelector<HTMLElement>('.arrangement-scroll');
            if (!header) return null;
            return [
                round(header.getBoundingClientRect().right),
                // The dock rises on a spring of its own, which is no animation the browser knows of.
                round(header.getBoundingClientRect().top),
                clip ? round(clip.getBoundingClientRect().width) : 0,
                clip ? round(clip.getBoundingClientRect().x) : 0,
                round(scroll?.scrollLeft ?? 0),
            ].join('|');
        };
        const until = performance.now() + 10_000;
        let last: string | null = null;
        let still = 0;
        const look = () => {
            const now = signature();
            still = now !== null && now === last ? still + 1 : 0;
            last = now;
            if (still >= 5) resolve(true);
            else if (performance.now() > until) resolve(false);
            else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    }));
    if (!settled) throw new Error('The field never stopped moving');
}

/** The last tick any clip in the document reaches — the song's end. */
export async function songEndTick(page: Page): Promise<number> {
    const clips = await flatClips(page);
    return clips.reduce((end, clip) => Math.max(end, clip.startTick + clip.lengthTick), 0);
}

/** Put the keyboard on the arrangement surface, where its binding set lives. */
export async function focusArrangement(page: Page): Promise<void> {
    await page.locator('[data-surface-root="arrangement"]').focus();
}

/** Which surface the player is looking at, read off the DOM the shell builds. */
export async function visibleSurface(page: Page): Promise<string | null> {
    return page.evaluate(() => {
        // The room of the dock when it is up, else the canvas, which is always there.
        const shown = [...document.querySelectorAll('[data-surface-root]')].findLast((element) => !element.hasAttribute('hidden') && !element.hasAttribute('inert'));
        return shown?.getAttribute('data-surface-root') ?? null;
    });
}

/** The clip one is inside of, once the flight into it is over. */
export const insideClip = (page: Page) => page.locator('.piano-roll:not([inert])');

/** Into a clip, by a double click on it unless `enter` goes another way, until everything is at rest. */
export async function goInsideClip(page: Page, clip: Locator, enter = () => clip.dblclick({ position: { x: 28, y: 34 } })): Promise<Locator> {
    await enter();
    const inside = insideClip(page);
    await expect(inside).toBeVisible();
    await expect(inside.locator('.piano-roll-note[data-note-id]').first()).toBeVisible();
    await inside.evaluate((element) => new Promise<void>((resolve) => {
        let last = '';
        let still = 0;
        const look = () => {
            const { x, y, width, height } = element.getBoundingClientRect();
            const now = [x, y, width, height].map(Math.round).join();
            still = now === last ? still + 1 : 0;
            last = now;
            if (still >= 5) resolve();
            else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
    }));
    return inside;
}

/** The middle of a square of the grid inside a clip, in sight, with `free` pixels to its right that no note is on. */
export async function emptySquare(inside: Locator, free = 60): Promise<{ x: number; y: number }> {
    const place = await inside.evaluate((root, wide) => {
        const view = root.closest('.arrangement-scroll')!.getBoundingClientRect();
        const field = root.querySelector('.piano-roll__field')!.getBoundingClientRect();
        const row = Number.parseFloat(root.closest('[data-track-id]')!.querySelector<HTMLElement>('.piano-key')!.style.height);
        const notes = [...root.querySelectorAll('.piano-roll-note[data-note-id]')].map((note) => note.getBoundingClientRect());
        const left = Math.max(field.left, document.querySelector('.arrangement-track__header')!.getBoundingClientRect().right) + 37;
        const top = Math.max(field.top, view.top);
        const bottom = Math.min(field.bottom, view.bottom);
        for (let y = field.top + (Math.ceil((top - field.top) / row) + 1.5) * row; y < bottom - row; y += row) {
            for (let x = left; x < Math.min(field.right, view.right) - wide; x += 12) {
                if (!notes.some((note) => note.top < y + row / 2 && note.bottom > y - row / 2 && note.left < x + wide && note.right > x - 12)) return { x, y };
            }
        }
        return null;
    }, free);
    if (!place) throw new Error('No empty square is in sight inside the clip');
    return place;
}

/**
 * Zoom with the shipped binding, one step per press, so the test exercises the
 * same path a player does. Each step is x1.25.
 */
export async function zoomIn(page: Page, steps: number): Promise<void> {
    await focusArrangement(page);
    for (let step = 0; step < steps; step += 1) {
        const before = await pxPerBar(page);
        await page.keyboard.press('=');
        await expect.poll(() => pxPerBar(page)).toBeGreaterThan(before);
    }
    // The view glides there.
    await settleField(page);
}

/** Zoom in until a bar is at least `target` pixels wide (T4 wants ~200px). */
export async function zoomToBarWidth(page: Page, target: number): Promise<number> {
    await focusArrangement(page);
    for (let attempt = 0; attempt < 20; attempt += 1) {
        const width = await pxPerBar(page);
        if (width >= target) return width;
        await page.keyboard.press('=');
        await expect.poll(() => pxPerBar(page)).toBeGreaterThan(width);
        await settleField(page);
    }
    throw new Error(`Could not reach ${target}px per bar`);
}

/** Live field geometry, measured the way the field itself computes it. */
export interface FieldMetrics {
    pxPerTick: number;
    ticksPerBar: number;
    pxPerBar: number;
    headerRight: number;
    scrollLeft: number;
    fieldTop: number;
}

export async function fieldMetrics(page: Page): Promise<FieldMetrics> {
    return page.evaluate(() => {
        const api = (window as unknown as { __openjammerE2E: { snapshot(): { ppq: number; timeSigNum?: number; timeSigDen?: number; tracks: Array<{ clips: Array<{ id?: string; lengthTick: number }> }> } | null } }).__openjammerE2E;
        const document_ = api.snapshot();
        const element = window.document.querySelector<HTMLElement>('.arrangement-clip');
        if (!document_ || !element) throw new Error('No arrangement on screen');
        const id = element.getAttribute('data-clip-id');
        const clip = document_.tracks.flatMap((track) => track.clips).find((item) => item.id === id);
        if (!clip) throw new Error('Rendered clip is not in the document');
        const rect = element.getBoundingClientRect();
        const pxPerTick = rect.width / clip.lengthTick;
        const beatsPerBar = document_.timeSigNum ?? 4;
        const ticksPerBar = document_.ppq * beatsPerBar * (4 / (document_.timeSigDen ?? 4));
        const header = window.document.querySelector<HTMLElement>('.arrangement-track__header');
        const scroll = window.document.querySelector<HTMLElement>('.arrangement-scroll');
        const ruler = window.document.querySelector<HTMLElement>('.arrangement-ruler-viewport');
        return {
            pxPerTick,
            ticksPerBar,
            pxPerBar: pxPerTick * ticksPerBar,
            headerRight: header ? header.getBoundingClientRect().right : 200,
            scrollLeft: scroll?.scrollLeft ?? 0,
            fieldTop: ruler ? ruler.getBoundingClientRect().bottom : 0,
        };
    });
}

export const pxPerBar = async (page: Page): Promise<number> => (await fieldMetrics(page)).pxPerBar;

export type Modifier = 'Alt' | 'Control' | 'Shift' | 'Meta';

export interface DragOptions {
    /** Held down before the press and released after the release. */
    modifiers?: readonly Modifier[];
    /** Pressed only once the pointer is already moving (snap override). */
    moveModifiers?: readonly Modifier[];
    steps?: number;
    /** Press Escape at the far end, before releasing. */
    escape?: boolean;
    /** Leave the button down and the pointer where it stopped. */
    hold?: boolean;
    /** Extra settle time at the far end, in ms. */
    dwell?: number;
}

/**
 * One pointer stream: press, cross the threshold in `steps`, release.
 *
 * `steps` matters. The gesture controller establishes its dominant axis at the
 * threshold crossing, so a single teleporting move would freeze the axis from a
 * jump instead of from a direction — which is not what a hand does.
 */
export async function dragBy(page: Page, from: { x: number; y: number }, deltaX: number, deltaY = 0, options: DragOptions = {}): Promise<void> {
    const { modifiers = [], moveModifiers = [], steps = 12, escape = false, hold = false, dwell = 0 } = options;
    for (const modifier of modifiers) await page.keyboard.down(modifier);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + deltaX / 4, from.y + deltaY / 4, { steps: Math.max(2, Math.round(steps / 4)) });
    for (const modifier of moveModifiers) await page.keyboard.down(modifier);
    await page.mouse.move(from.x + deltaX, from.y + deltaY, { steps });
    if (dwell) await page.waitForTimeout(dwell);
    if (escape) await page.keyboard.press('Escape');
    if (hold) return;
    await page.mouse.up();
    for (const modifier of [...moveModifiers].reverse()) await page.keyboard.up(modifier);
    for (const modifier of [...modifiers].reverse()) await page.keyboard.up(modifier);
}

/** Finish a `hold: true` drag. */
export async function releaseDrag(page: Page, options: DragOptions = {}): Promise<void> {
    await page.mouse.up();
    for (const modifier of [...(options.moveModifiers ?? [])].reverse()) await page.keyboard.up(modifier);
    for (const modifier of [...(options.modifiers ?? [])].reverse()) await page.keyboard.up(modifier);
}

/**
 * Grab a clip and move it.
 *
 * The grab point is deliberately kept clear of the header column: the header's
 * col-resize grip is 6px wide at z-index 20, so a clip that starts at tick 0
 * has its first ~3 pixels covered by it. Pressing there resizes the header
 * instead of moving the clip — silently, and the document never changes.
 */
export async function clipGrabPoint(page: Page, clip: Locator, fromLeft = 24): Promise<{ x: number; y: number }> {
    const box = await clip.boundingBox();
    if (!box) throw new Error('Clip has no layout box');
    const { headerRight } = await fieldMetrics(page);
    return { x: Math.max(box.x + fromLeft, headerRight + 12), y: box.y + box.height / 2 };
}

export async function dragClip(page: Page, clip: Locator, deltaX: number, deltaY = 0, options: DragOptions = {}): Promise<void> {
    await dragBy(page, await clipGrabPoint(page, clip), deltaX, deltaY, options);
}

/** Drag a clip start or end edge. The hit zone is min(8px, width/2 - 1). */
export async function dragClipEdge(page: Page, clip: Locator, edge: 'start' | 'end', deltaX: number, options: DragOptions = {}): Promise<void> {
    const box = await clip.boundingBox();
    if (!box) throw new Error('Clip has no layout box');
    const x = edge === 'start' ? box.x + 3 : box.x + box.width - 3;
    await dragBy(page, { x, y: box.y + box.height / 2 }, deltaX, 0, options);
}

/** Every clip in the document, flattened, with the track it sits on. */
export interface FlatClip { id: string; trackId: string; startTick: number; lengthTick: number; sourceId: string; sourceStart?: number; mute?: boolean }

export async function flatClips(page: Page): Promise<FlatClip[]> {
    const document_ = await snapshot(page) as { tracks: Array<{ id?: string; ref: string; clips: Array<Record<string, unknown>> }> };
    return document_.tracks.flatMap((track) => track.clips.map((clip) => ({ ...(clip as unknown as FlatClip), trackId: track.id ?? track.ref })));
}

export const clipCount = async (page: Page): Promise<number> => (await flatClips(page)).length;

/** The document locations, by kind. */
export async function locationsOf(page: Page): Promise<Array<{ id?: string; name: string; kind: string; startTick: number; endTick?: number }>> {
    const document_ = await snapshot(page) as { locations?: Array<{ id?: string; name: string; kind: string; startTick: number; endTick?: number }> };
    return document_.locations ?? [];
}

/** What the shipped transport says about itself, read the way a player reads it. */
export const playButton = (page: Page) => page.locator('.oj-transport__play');
export const positionReadout = (page: Page) => page.locator('.oj-transport__position');

export async function isPlaying(page: Page): Promise<boolean> {
    return (await playButton(page).getAttribute('aria-label')) === 'Stop';
}

/** `Playhead at 4.1` reads back as `4.1`. */
export async function playheadDisplay(page: Page): Promise<string> {
    const label = await positionReadout(page).getAttribute('aria-label');
    return (label ?? '').replace(/^Playhead at\s*/, '');
}
