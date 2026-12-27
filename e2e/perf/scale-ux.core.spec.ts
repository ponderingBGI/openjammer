import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { FolderSound, Said } from '../../src/store/folderStore';
import { bootCore, loadCoreFixture, playheadDisplay, raiseTimeline, showCanvas, waitForSongBound } from '../journeys/coreSupport';
import { profilePhase, type PhaseProfile } from './tracing';

/**
 * End-to-end browser UX stress & CDP profiling harness.
 *
 * Works with EITHER:
 * - Page core (`public/core-web`, staged by `bun run build:core-web`), OR
 * - Local `oj serve --ws` (located via `OJ_BIN`, `CARGO_TARGET_DIR`, or `core/target`).
 *
 * Measures:
 * 1. Timeline scroll, pointer zoom, clip drag, and rolling playhead on 100 tracks
 *    (`p50/p95/p99` frame times, FPS, >16.6ms & >50ms frames, long tasks, JS heap,
 *    DOM node count, `LayoutCount`, `RecalcStyleCount`, and `__ojCore` reproject counters).
 * 2. Canvas pan + wheel zoom on a live multi-node patch (200+ nodes).
 * 3. Huge music library search (10k+ items) cold open and keystroke-to-paint latency.
 * 4. In-browser agent tool E2E latency & payload/token sizes (`look`, `read_song`, `find`).
 *
 * Emits structured JSON to `${OJ_PERF_RESULTS_DIR ?? 'perf-results'}/e2e-ux-stats.json`.
 */

const RESULTS_DIR = process.env.OJ_PERF_RESULTS_DIR ?? 'perf-results';
const STATS_PATH = join(RESULTS_DIR, 'e2e-ux-stats.json');
const RUN_ID = process.env.OJ_PERF_RUN_ID ?? `${process.ppid}`;
const LIBRARY_COUNT = Number(process.env.OJ_PERF_LIBRARY_COUNT ?? '10000');
const CANVAS_VOICES = Number(process.env.OJ_PERF_CANVAS_VOICES ?? '50'); // 50 * 4 + 1 = 201 nodes

const CORE_DIR = join(process.cwd(), 'core');
const HAS_PAGE_CORE = existsSync(join(process.cwd(), 'public', 'core-web', 'index.json'));
const OJ_BINARY = [
    process.env.OJ_BIN ? resolve(process.env.OJ_BIN) : undefined,
    process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR, 'release/oj') : undefined,
    process.env.CARGO_TARGET_DIR ? resolve(process.env.CARGO_TARGET_DIR, 'debug/oj') : undefined,
    join(CORE_DIR, 'target/release/oj'),
    join(CORE_DIR, 'target/debug/oj'),
].find((path): path is string => typeof path === 'string' && existsSync(path));

test.skip(!HAS_PAGE_CORE && !OJ_BINARY, 'neither public/core-web nor an oj binary is available');

interface KeystrokeSample {
    query: string;
    totalMs: number;
    perKeystrokeMs: number[];
    p50Ms: number;
    p95Ms: number;
    maxMs: number;
    resultRowsVisible: number;
}

interface AgentToolSample {
    tool: string;
    args: Record<string, unknown>;
    ok: boolean;
    durationMs: number;
    chars: number;
    estTokens: number;
    truncated: boolean;
}

interface E2eUxReport {
    runId: string;
    generatedAt: string;
    engineMode: 'page-core' | 'ws-server';
    libraryCount: number;
    timeline?: {
        tracks: number;
        coldOpenMs: number;
        boundMs?: number;
        scroll: PhaseProfile;
        zoom: PhaseProfile;
        drag: PhaseProfile;
        playhead?: PhaseProfile;
    };
    canvas?: {
        patchNodes: number;
        renderedCards: number;
        coldOpenMs: number;
        pan: PhaseProfile;
        zoom: PhaseProfile;
    };
    librarySearch?: {
        itemCount: number;
        openToPaintMs: number;
        openProfile: PhaseProfile;
        keystrokes: KeystrokeSample[];
        typingProfile: PhaseProfile;
    };
    agentE2E?: {
        tracks: number;
        calls: AgentToolSample[];
    };
}

interface BrowserFolder {
    id: string;
    name: string;
    place: { app: string };
    sounds: FolderSound[];
}

const round = (n: number): number => Number(n.toFixed(2));

function percentile(values: readonly number[], fraction: number): number {
    if (!values.length) return 0;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)]!;
}

async function mergeReport(patch: Partial<E2eUxReport>): Promise<void> {
    const engineMode: E2eUxReport['engineMode'] = HAS_PAGE_CORE ? 'page-core' : 'ws-server';
    const fresh: E2eUxReport = {
        runId: RUN_ID,
        generatedAt: new Date().toISOString(),
        engineMode,
        libraryCount: LIBRARY_COUNT,
    };
    let existing = fresh;
    try {
        const parsed = JSON.parse(await readFile(STATS_PATH, 'utf8')) as Partial<E2eUxReport>;
        if (parsed.runId === RUN_ID) existing = { ...fresh, ...parsed };
    } catch {
        // First test in this invocation creates the file.
    }
    const next: E2eUxReport = { ...existing, ...patch, runId: RUN_ID, engineMode, generatedAt: new Date().toISOString() };
    await mkdir(dirname(STATS_PATH), { recursive: true });
    await writeFile(STATS_PATH, `${JSON.stringify(next, null, 2)}\n`);
}

function buildCanvasPatch(voices: number): { text: string; nodes: number } {
    const lines: string[] = [];
    for (let v = 0; v < voices; v++) {
        lines.push(`node o${v} audio.saw freq=${55 + (v % 400)} level=0.04`);
        lines.push(`node f${v} audio.lowpass cutoff=${400 + (v % 12) * 200}`);
        lines.push(`node g${v} audio.gain gain=0.85`);
        lines.push(`node m${v} audio.mix`);
        lines.push(`wire o${v}.audio -> f${v}.audio`);
        lines.push(`wire f${v}.audio -> g${v}.audio`);
        lines.push(`wire g${v}.audio -> m${v}.a`);
        if (v > 0) lines.push(`wire m${v - 1}.audio -> m${v}.b`);
    }
    lines.push('node master audio.out');
    if (voices > 0) lines.push(`wire m${voices - 1}.audio -> master.audio`);
    return { text: `${lines.join('\n')}\n`, nodes: voices * 4 + 1 };
}

function buildBrowserLibrary(count: number): { folders: Record<string, BrowserFolder>; said: Record<string, Said> } {
    const genres = ['Deep House', 'Techno', 'Ambient', 'Drum and Bass', 'Lo-Fi', 'Synthwave', 'Jazz', 'Funk'];
    const categories = ['Drums/Kicks', 'Drums/Snares', 'Bass/Sub', 'Synths/Pads', 'Synths/Leads', 'Keys/Piano', 'Vocals/Chops', 'FX/Risers'];
    const adjectives = ['Warm', 'Dark', 'Dusty', 'Punchy', 'Lush', 'Analog', 'Crisp', 'Deep', 'Vintage', 'Wide'];
    const nouns = ['Kick', 'Snare', 'Hat', 'Loop', 'Pad', 'Lead', 'Bass', 'Chord', 'Piano', 'Vocal'];
    const keys = ['C', 'Cm', 'D', 'Dm', 'E', 'Em', 'F', 'G', 'A', 'Am'];

    const folderCount = 4;
    const perFolder: FolderSound[][] = Array.from({ length: folderCount }, () => []);
    const said: Record<string, Said> = {};
    for (let i = 0; i < count; i++) {
        const f = i % folderCount;
        const genre = genres[i % genres.length]!;
        const cat = categories[(i * 3) % categories.length]!;
        const adj = adjectives[i % adjectives.length]!;
        const noun = nouns[Math.floor(i / adjectives.length) % nouns.length]!;
        const bpm = 80 + (i % 100);
        const key = keys[Math.floor(i / (adjectives.length * nouns.length)) % keys.length]!;
        const path = `0${(i % 9) + 1} - ${genre}/${cat}/${adj}_${noun}_${bpm}bpm_${key}_${i}.wav`;
        perFolder[f]!.push({
            path,
            size: 192_044,
            modified: 1_700_000_000_000 + i * 1_000,
            seconds: 2.0,
            bpm,
            key,
            read: 2,
        });
        if (i % 40 === 0) {
            said[`perf-folder-${f}/${path}`] = { more: [genre.toLowerCase(), adj.toLowerCase()] };
        }
    }

    const folders: Record<string, BrowserFolder> = {};
    for (let f = 0; f < folderCount; f++) {
        folders[`perf-folder-${f}`] = {
            id: `perf-folder-${f}`,
            name: `Pack ${f + 1} ${genres[f]}`,
            place: { app: `/music/pack-${f + 1}` },
            sounds: perFolder[f]!,
        };
    }
    return { folders, said };
}

async function waitTwoFrames(page: Page): Promise<void> {
    await page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            }),
    );
}

interface WsEngine {
    dir: string;
    proc: ChildProcess;
    url: string;
}

async function startWsEngine(patchText: string): Promise<WsEngine> {
    const dir = mkdtempSync(join(tmpdir(), 'oj-e2e-ux-'));
    const patchFile = join(dir, 'patch.oj');
    writeFileSync(patchFile, patchText);
    const proc = spawn(OJ_BINARY!, ['serve', patchFile, '--ws', '127.0.0.1:0'], {
        cwd: dir,
        stdio: 'ignore',
        env: { ...process.env, OJ_HOME: process.env.OJ_HOME ?? CORE_DIR, OJ_TRUST: process.env.OJ_TRUST ?? 'open' },
    });
    const readDoor = () => (existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '');
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [wsUrl, word] = readDoor().split(/\s+/) as [string, string];
    return { dir, proc, url: `/?core=1&engine=${wsUrl.replace(/^ws:\/\//, '')}#${word}` };
}

function stopWsEngine(ws: WsEngine | null): void {
    if (!ws) return;
    ws.proc.kill();
    rmSync(ws.dir, { recursive: true, force: true });
}

async function bootSession(page: Page, ws: WsEngine | null): Promise<void> {
    if (HAS_PAGE_CORE) {
        await bootCore(page);
        return;
    }
    if (!ws) throw new Error('No WS engine started');
    await page.goto(ws.url);
    await expect
        .poll(
            () =>
                page
                    .evaluate(() => Boolean((window as unknown as { __ojCore?: { session: { hasSnapshot: boolean } } }).__ojCore?.session.hasSnapshot))
                    .catch(() => false),
            { timeout: 60_000 },
        )
        .toBe(true);
}

test.describe('@perf E2E UX Stress & CDP Profiling Suite', () => {
    let baseWs: WsEngine | null = null;

    test.beforeAll(async () => {
        if (!HAS_PAGE_CORE && OJ_BINARY) {
            baseWs = await startWsEngine('node o0 audio.saw freq=220 level=0.05\nnode out audio.out\nwire o0.audio -> out.audio\n');
        }
    });

    test.afterAll(() => {
        stopWsEngine(baseWs);
    });

    test('timeline smoothness profile on hundredTracks', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        const tracesDir = join(RESULTS_DIR, 'traces-e2e-ux');

        const t0 = performance.now();
        if (HAS_PAGE_CORE) {
            await loadCoreFixture(page, 'hundredTracks', { bound: false });
        } else {
            await bootSession(page, baseWs);
            await page.evaluate(() => {
                (window as unknown as { __openjammerE2E: { setFixture(name: string): void } }).__openjammerE2E.setFixture('hundredTracks');
            });
            await raiseTimeline(page);
        }
        await expect(page.locator('.arrangement-track')).not.toHaveCount(0, { timeout: 30_000 });
        await expect(page.locator('.arrangement-clip')).not.toHaveCount(0, { timeout: 30_000 });
        const coldOpenMs = round(performance.now() - t0);

        const scroll = await profilePhase(page, join(tracesDir, 'timeline-scroll.json'), async () => {
            await page.locator('.arrangement-scroll').evaluate(async (element) => {
                element.scrollTop = 0;
                const max = element.scrollHeight - element.clientHeight;
                const started = performance.now();
                await new Promise<void>((resolve) => {
                    const step = (now: number) => {
                        const progress = Math.min(1, (now - started) / 2_000);
                        element.scrollTop = max * progress;
                        if (progress < 1) requestAnimationFrame(step);
                        else requestAnimationFrame(() => resolve());
                    };
                    requestAnimationFrame(step);
                });
            });
        });

        const zoom = await profilePhase(page, join(tracesDir, 'timeline-zoom.json'), async () => {
            const box = await page.locator('.arrangement-scroll').boundingBox();
            if (!box) throw new Error('Arrangement scroll surface has no layout box');
            await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.45);
            await page.keyboard.down('Control');
            for (let i = 0; i < 30; i++) {
                await page.mouse.wheel(0, i < 15 ? -14 : 14);
                await page.waitForTimeout(17);
            }
            await page.keyboard.up('Control');
            await waitTwoFrames(page);
        });

        await page.locator('.arrangement-scroll').evaluate((el) => {
            el.scrollTop = 0;
            el.scrollLeft = 0;
        });
        const firstClip = await page.evaluate(() => {
            const track = (
                window as unknown as {
                    __openjammerE2E: { snapshot(): { tracks: Array<{ clips: Array<{ id: string; startTick: number }> }> } | null };
                }
            ).__openjammerE2E.snapshot()?.tracks[0];
            return [...(track?.clips ?? [])].sort((a, b) => a.startTick - b.startTick)[0]?.id;
        });
        if (!firstClip) throw new Error('First track has no clip');
        const clip = page.locator(`.arrangement-clip[data-clip-id="${firstClip}"]`);
        await expect(clip).toBeVisible();

        const drag = await profilePhase(page, join(tracesDir, 'timeline-drag.json'), async () => {
            const box = await clip.boundingBox();
            if (!box) throw new Error('Clip has no bounding box');
            const startX = box.x + Math.min(20, box.width / 2);
            const startY = box.y + box.height / 2;
            await page.mouse.move(startX, startY);
            await page.mouse.down();
            for (let step = 0; step < 12; step++) {
                await page.mouse.move(startX + 40 + (step % 2) * 8, startY, { steps: 2 });
                await page.waitForTimeout(16);
            }
            await page.mouse.up();
            await waitTwoFrames(page);
        });

        let boundMs: number | undefined;
        let playhead: PhaseProfile | undefined;
        if (HAS_PAGE_CORE) {
            boundMs = await waitForSongBound(page, 30_000);
            const transport = page.getByRole('group', { name: 'Transport' });
            const parked = await playheadDisplay(page);
            const ph = await profilePhase(page, join(tracesDir, 'timeline-playhead.json'), async () => {
                await transport.getByRole('button', { name: 'Play', exact: true }).click();
                await expect(transport.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
                await expect.poll(() => playheadDisplay(page), { timeout: 5_000 }).not.toBe(parked);
                await page.waitForTimeout(3_000);
                await transport.getByRole('button', { name: 'Stop', exact: true }).click();
            });
            playhead = ph.profile;
        }

        const section = {
            timeline: {
                tracks: 100,
                coldOpenMs,
                ...(boundMs !== undefined ? { boundMs } : {}),
                scroll: scroll.profile,
                zoom: zoom.profile,
                drag: drag.profile,
                ...(playhead ? { playhead } : {}),
            },
        };
        await mergeReport(section);
        console.log('[E2E-UX] timeline:', JSON.stringify(section));
        await testInfo.attach('e2e-timeline.json', { body: JSON.stringify(section, null, 2), contentType: 'application/json' });

        expect(scroll.profile.frames.frameCount).toBeGreaterThan(1);
        expect(zoom.profile.frames.frameCount).toBeGreaterThan(1);
        expect(drag.profile.frames.frameCount).toBeGreaterThan(1);
    });

    test('canvas pan & zoom smoothness on multi-node patch', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        const tracesDir = join(RESULTS_DIR, 'traces-e2e-ux');
        const patch = buildCanvasPatch(CANVAS_VOICES);

        let canvasWs: WsEngine | null = null;
        try {
            const t0 = performance.now();
            if (!HAS_PAGE_CORE && OJ_BINARY) {
                canvasWs = await startWsEngine(patch.text);
                await bootSession(page, canvasWs);
            } else {
                await bootCore(page);
                await page.evaluate(async (lines) => {
                    const session = (window as unknown as { __ojCore: { session: { edit(l: string[]): Promise<unknown> } } }).__ojCore.session;
                    await session.edit(lines);
                }, patch.text.trim().split('\n'));
                await showCanvas(page);
            }

            await expect
                .poll(
                    () =>
                        page.evaluate(() => {
                            const w = window as unknown as { __ojCore?: { session: { patch: { nodes: Map<string, unknown> } } } };
                            return {
                                nodes: w.__ojCore?.session.patch.nodes.size ?? 0,
                                cards: document.querySelectorAll('[data-canvas-node-root]').length,
                            };
                        }),
                    { timeout: 60_000 },
                )
                .toEqual(expect.objectContaining({ nodes: patch.nodes }));
            await expect.poll(() => page.locator('[data-canvas-node-root]').count(), { timeout: 60_000 }).toBeGreaterThan(0);
            const renderedCards = await page.locator('[data-canvas-node-root]').count();
            const coldOpenMs = round(performance.now() - t0);
            await waitTwoFrames(page);

            const canvasEl = page.locator('.node-canvas');
            const canvasBox = await canvasEl.boundingBox();
            if (!canvasBox) throw new Error('Canvas has no layout box');
            const cx = canvasBox.x + canvasBox.width * 0.5;
            const cy = canvasBox.y + canvasBox.height * 0.5;

            const canvasPan = await profilePhase(page, join(tracesDir, 'canvas-pan.json'), async () => {
                await page.mouse.move(cx, cy);
                for (let i = 0; i < 36; i++) {
                    await page.mouse.wheel(i < 18 ? 45 : -45, i < 18 ? 25 : -25);
                    await page.waitForTimeout(17);
                }
                await waitTwoFrames(page);
            });

            const canvasZoom = await profilePhase(page, join(tracesDir, 'canvas-zoom.json'), async () => {
                await page.mouse.move(cx, cy);
                await page.keyboard.down('Control');
                for (let i = 0; i < 30; i++) {
                    await page.mouse.wheel(0, i < 15 ? -16 : 16);
                    await page.waitForTimeout(17);
                }
                await page.keyboard.up('Control');
                await waitTwoFrames(page);
            });

            const section = {
                canvas: {
                    patchNodes: patch.nodes,
                    renderedCards,
                    coldOpenMs,
                    pan: canvasPan.profile,
                    zoom: canvasZoom.profile,
                },
            };
            await mergeReport(section);
            console.log('[E2E-UX] canvas:', JSON.stringify(section));
            await testInfo.attach('e2e-canvas.json', { body: JSON.stringify(section, null, 2), contentType: 'application/json' });

            expect(renderedCards).toBeGreaterThan(0);
            expect(canvasPan.profile.frames.frameCount).toBeGreaterThan(1);
            expect(canvasZoom.profile.frames.frameCount).toBeGreaterThan(1);
        } finally {
            stopWsEngine(canvasWs);
        }
    });

    test('music library search keystroke-to-paint latency at scale', async ({ page }, testInfo) => {
        test.setTimeout(120_000);
        const tracesDir = join(RESULTS_DIR, 'traces-e2e-ux');
        await bootSession(page, baseWs);

        const { folders, said } = buildBrowserLibrary(LIBRARY_COUNT);
        await page.evaluate(
            ({ folders, said }) => {
                (
                    window as unknown as {
                        __openjammerE2E: {
                            setLibraryFolders(f: Record<string, BrowserFolder>, s?: Record<string, Said>): void;
                        };
                    }
                ).__openjammerE2E.setLibraryFolders(folders, said);
            },
            { folders, said },
        );

        const open = await profilePhase(page, join(tracesDir, 'library-open.json'), async () => {
            const t0 = performance.now();
            await page.evaluate(() => {
                (window as unknown as { __openjammerE2E: { openLibrary(): void } }).__openjammerE2E.openLibrary();
            });
            await expect(page.getByRole('searchbox', { name: 'Search sounds and tags' })).toBeVisible({ timeout: 30_000 });
            await expect(page.getByRole('listbox', { name: 'Sounds' })).toBeVisible({ timeout: 30_000 });
            await waitTwoFrames(page);
            return round(performance.now() - t0);
        });

        const searchBox = page.getByRole('searchbox', { name: 'Search sounds and tags' });
        const keystrokes: KeystrokeSample[] = [];
        const queries = ['warm pad', '120-128 Am'];

        const typing = await profilePhase(page, join(tracesDir, 'library-typing.json'), async () => {
            for (const query of queries) {
                await searchBox.fill('');
                await waitTwoFrames(page);
                const perKeystrokeMs: number[] = [];
                const tQuery = performance.now();
                for (const ch of query) {
                    const tk0 = performance.now();
                    await searchBox.pressSequentially(ch, { delay: 0 });
                    await waitTwoFrames(page);
                    perKeystrokeMs.push(round(performance.now() - tk0));
                }
                const totalMs = round(performance.now() - tQuery);
                const resultRowsVisible = await page.getByRole('listbox', { name: 'Sounds' }).locator('[role="option"]').count();
                keystrokes.push({
                    query,
                    totalMs,
                    perKeystrokeMs,
                    p50Ms: round(percentile(perKeystrokeMs, 0.5)),
                    p95Ms: round(percentile(perKeystrokeMs, 0.95)),
                    maxMs: round(Math.max(...perKeystrokeMs, 0)),
                    resultRowsVisible,
                });
            }
        });

        const section = {
            librarySearch: {
                itemCount: LIBRARY_COUNT,
                openToPaintMs: open.result,
                openProfile: open.profile,
                keystrokes,
                typingProfile: typing.profile,
            },
        };
        await mergeReport(section);
        console.log('[E2E-UX] librarySearch:', JSON.stringify(section));
        await testInfo.attach('e2e-library-search.json', { body: JSON.stringify(section, null, 2), contentType: 'application/json' });

        expect(keystrokes.length).toBe(queries.length);
        expect(keystrokes[0]!.resultRowsVisible).toBeGreaterThan(0);
    });

    test('in-browser agent tool E2E latency and payload sizes on hundredTracks', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        if (HAS_PAGE_CORE) {
            await loadCoreFixture(page, 'hundredTracks', { bound: true, within: 30_000 });
        } else {
            await bootSession(page, baseWs);
            await page.evaluate(() => {
                (window as unknown as { __openjammerE2E: { setFixture(name: string): void } }).__openjammerE2E.setFixture('hundredTracks');
            });
            await waitTwoFrames(page);
        }

        const callsToRun: Array<{ tool: string; args: Record<string, unknown> }> = [
            { tool: 'look', args: { what: 'kinds', of: 'lowpass' } },
            { tool: 'read_song', args: {} },
            { tool: 'find', args: { words: 'warm pad' } },
        ];

        const calls: AgentToolSample[] = [];
        for (const call of callsToRun) {
            const sample = await page.evaluate(async ({ tool, args }) => {
                const t0 = performance.now();
                const res = await (
                    window as unknown as {
                        __openjammerE2E: { agentTool(name: string, a: unknown): Promise<{ ok: boolean; text: string }> };
                    }
                ).__openjammerE2E.agentTool(tool, args);
                const durationMs = Number((performance.now() - t0).toFixed(2));
                const chars = res.text.length;
                return {
                    tool,
                    args,
                    ok: res.ok,
                    durationMs,
                    chars,
                    estTokens: Math.ceil(chars / 4),
                    truncated: res.text.includes('(the rest is left out: ask for less)'),
                };
            }, call);
            calls.push(sample);
        }

        const section = { agentE2E: { tracks: 100, calls } };
        await mergeReport(section);
        console.log('[E2E-UX] agentE2E:', JSON.stringify(section));
        await testInfo.attach('e2e-agent-tools.json', { body: JSON.stringify(section, null, 2), contentType: 'application/json' });

        for (const c of calls) expect(c.ok, `${c.tool} succeeded`).toBe(true);
    });
});
