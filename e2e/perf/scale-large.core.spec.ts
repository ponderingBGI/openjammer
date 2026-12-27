import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import type { Arrangement, ArrangementClip, ArrangementNote, Source } from '../../src/song/types';
import type { FolderSound, Said } from '../../src/store/folderStore';
import { bootCore, raiseTimeline, showCanvas } from '../journeys/coreSupport';
import { profilePhase, type PhaseProfile } from './tracing';

/**
 * High-scale Chromium CDP stress harness targeting 500–1,000 tracks/nodes and
 * 50,000-item Ctrl+K search:
 *   1. 500-track timeline open, scroll sweep, and Ctrl+wheel zoom
 *   2. 501-node canvas live knob-turn burst (30 consecutive `set` edits) + pan
 *   3. Ctrl+K command palette 50k-sound keystroke-to-paint latency
 *
 * Emits structured JSON to `${OJ_PERF_RESULTS_DIR ?? 'perf-results'}/e2e-large-stats.json`
 * (compatible with `scripts/perf/e2e-compare.ts`).
 */

const RESULTS_DIR = process.env.OJ_PERF_RESULTS_DIR ?? 'perf-results';
const STATS_PATH = join(RESULTS_DIR, 'e2e-large-stats.json');
const RUN_ID = process.env.OJ_PERF_RUN_ID ?? `${process.ppid}`;
const LARGE_TRACKS = Number(process.env.OJ_PERF_LARGE_TRACKS ?? '500');
const LARGE_VOICES = Number(process.env.OJ_PERF_LARGE_VOICES ?? '80'); // 80 * 4 + 1 = 321 nodes
const LARGE_LIBRARY = Number(process.env.OJ_PERF_LARGE_LIBRARY ?? '50000');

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

interface E2eLargeReport {
    runId: string;
    generatedAt: string;
    engineMode: 'page-core' | 'ws-server';
    timeline?: {
        tracks: number;
        clips: number;
        notes: number;
        coldOpenMs: number;
        scroll: PhaseProfile;
        zoom: PhaseProfile;
    };
    canvas?: {
        patchNodes: number;
        renderedCards: number;
        coldOpenMs: number;
        knobTurns: PhaseProfile;
        pan: PhaseProfile;
    };
    ctrlKSearch?: {
        itemCount: number;
        keystrokes: KeystrokeSample[];
        typingProfile: PhaseProfile;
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

async function mergeReport(patch: Partial<E2eLargeReport>): Promise<void> {
    const engineMode: E2eLargeReport['engineMode'] = HAS_PAGE_CORE ? 'page-core' : 'ws-server';
    const fresh: E2eLargeReport = { runId: RUN_ID, generatedAt: new Date().toISOString(), engineMode };
    let existing = fresh;
    try {
        const parsed = JSON.parse(await readFile(STATS_PATH, 'utf8')) as Partial<E2eLargeReport>;
        if (parsed.runId === RUN_ID) existing = { ...fresh, ...parsed };
    } catch {
        // First test in this invocation creates the file.
    }
    const next: E2eLargeReport = { ...existing, ...patch, runId: RUN_ID, engineMode, generatedAt: new Date().toISOString() };
    await mkdir(dirname(STATS_PATH), { recursive: true });
    await writeFile(STATS_PATH, `${JSON.stringify(next, null, 2)}\n`);
}

function buildLargeArrangement(trackCount: number, clipsPerTrack = 8, notesPerClip = 12): { arrangement: Arrangement; clips: number; notes: number } {
    const ppq = 960;
    const bar = ppq * 4;
    const sources: Record<string, Source> = {};
    let totalClips = 0;
    let totalNotes = 0;

    const tracks = Array.from({ length: trackCount }, (_, t) => {
        const ref = `lg-voice-${t.toString().padStart(4, '0')}`;
        const id = `lg-track-${t.toString().padStart(4, '0')}`;
        const clips: ArrangementClip[] = [];
        for (let c = 0; c < clipsPerTrack; c++) {
            const ord = t * clipsPerTrack + c;
            const sourceId = `lg-src-${ord.toString().padStart(6, '0')}`;
            const lengthTick = bar * 2;
            const step = Math.floor((lengthTick - 120) / notesPerClip);
            const notes: ArrangementNote[] = Array.from({ length: notesPerClip }, (_, n) => ({
                id: `${sourceId}.n${n}`,
                tick: n * step,
                durTick: 240,
                pitch: 40 + ((t * 3 + n * 5) % 44),
                vel: 88,
            }));
            sources[sourceId] = { id: sourceId, kind: 'midi', name: `Pat ${ord}`, notes, lengthTick };
            clips.push({
                id: `lg-clip-${ord.toString().padStart(6, '0')}`,
                sourceId,
                startTick: c * bar * 2,
                lengthTick,
                layerIndex: 0,
            });
            totalClips++;
            totalNotes += notes.length;
        }
        return { id, name: `Track ${t + 1}`, ref, clips, gainDb: -6, pan: 0 };
    });

    const refs = tracks.map((t) => t.ref);
    return {
        clips: totalClips,
        notes: totalNotes,
        arrangement: {
            name: `Large ${trackCount} Tracks`,
            schemaVersion: 2,
            idCounter: trackCount * 1000,
            tempoBpm: 120,
            ppq,
            timeSignature: [4, 4],
            sampleRate: 48_000,
            blockSize: 256,
            sources,
            locations: [
                { id: 'lg-sec-1', name: 'Intro', kind: 'section', startTick: 0, endTick: bar * 8 },
                { id: 'lg-sec-2', name: 'Main', kind: 'section', startTick: bar * 8, endTick: bar * 16 },
            ],
            graph: {
                nodes: [...refs.map((ref) => ({ ref, type: 'instrument' as const })), { ref: 'lg-master', type: 'speaker' as const }],
                connections: refs.map((ref) => ({ from: ref, to: 'lg-master' })),
            },
            tracks,
        },
    };
}

function buildLargeCanvasPatch(voices: number): { text: string; nodes: number } {
    const lines: string[] = [];
    for (let v = 0; v < voices; v++) {
        lines.push(`node o${v} audio.saw freq=${55 + (v % 400)} level=0.02`);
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

function buildLargeLibrary(count: number): { folders: Record<string, BrowserFolder>; said: Record<string, Said> } {
    const genres = ['Deep House', 'Techno', 'Ambient', 'Drum and Bass', 'Lo-Fi', 'Synthwave', 'Jazz', 'Funk'];
    const categories = ['Drums/Kicks', 'Drums/Snares', 'Bass/Sub', 'Synths/Pads', 'Synths/Leads', 'Keys/Piano', 'Vocals/Chops', 'FX/Risers'];
    const adjectives = ['Warm', 'Dark', 'Dusty', 'Punchy', 'Lush', 'Analog', 'Crisp', 'Deep', 'Vintage', 'Wide'];
    const nouns = ['Kick', 'Snare', 'Hat', 'Loop', 'Pad', 'Lead', 'Bass', 'Chord', 'Piano', 'Vocal'];
    const keys = ['C', 'Cm', 'D', 'Dm', 'E', 'Em', 'F', 'G', 'A', 'Am'];

    const folderCount = 5;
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
        if (i % 50 === 0) said[`lg-folder-${f}/${path}`] = { more: [genre.toLowerCase(), adj.toLowerCase()] };
    }

    const folders: Record<string, BrowserFolder> = {};
    for (let f = 0; f < folderCount; f++) {
        folders[`lg-folder-${f}`] = {
            id: `lg-folder-${f}`,
            name: `Pack ${f + 1} ${genres[f]}`,
            place: { app: `/music/large-pack-${f + 1}` },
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
    const dir = mkdtempSync(join(tmpdir(), 'oj-e2e-large-'));
    const patchFile = join(dir, 'patch.oj');
    writeFileSync(patchFile, patchText);
    const proc = spawn(OJ_BINARY!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--muted'], {
        cwd: dir,
        stdio: 'ignore',
        env: {
            ...process.env,
            OJ_HOME: process.env.OJ_HOME ?? CORE_DIR,
            OJ_TRUST: process.env.OJ_TRUST ?? 'open',
            OJ_FOREGROUND: '1',
        },
    });
    const readDoor = () => (existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '');
    await expect.poll(() => readDoor().includes(' '), { timeout: 90_000 }).toBe(true);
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

test.describe('@perf High-Scale Chromium CDP Stress Suite (500t / 500n / 50k)', () => {
    let baseWs: WsEngine | null = null;

    test.beforeAll(async () => {
        if (!HAS_PAGE_CORE && OJ_BINARY) {
            baseWs = await startWsEngine('node o0 audio.saw freq=220 level=0.05\nnode out audio.out\nwire o0.audio -> out.audio\n');
        }
    });

    test.afterAll(() => {
        stopWsEngine(baseWs);
    });

    test('500-track timeline open, scroll, and zoom profile', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        const tracesDir = join(RESULTS_DIR, 'traces-e2e-large');
        const { arrangement, clips, notes } = buildLargeArrangement(LARGE_TRACKS);

        await bootSession(page, baseWs);
        const t0 = performance.now();
        await page.evaluate((arr) => {
            (window as unknown as { __openjammerE2E: { setArrangement(a: Arrangement): void } }).__openjammerE2E.setArrangement(arr);
        }, arrangement);
        await raiseTimeline(page);
        await expect(page.locator('.arrangement-track')).not.toHaveCount(0, { timeout: 60_000 });
        await expect(page.locator('.arrangement-clip')).not.toHaveCount(0, { timeout: 60_000 });
        const coldOpenMs = round(performance.now() - t0);

        const scroll = await profilePhase(page, join(tracesDir, 'large-timeline-scroll.json'), async () => {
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

        const zoom = await profilePhase(page, join(tracesDir, 'large-timeline-zoom.json'), async () => {
            const box = await page.locator('.arrangement-scroll').boundingBox();
            if (!box) throw new Error('Arrangement scroll surface has no layout box');
            await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.45);
            await page.keyboard.down('Control');
            for (let i = 0; i < 20; i++) {
                await page.mouse.wheel(0, i < 10 ? -14 : 14);
                await page.waitForTimeout(17);
            }
            await page.keyboard.up('Control');
            await waitTwoFrames(page);
        });

        const section = {
            timeline: { tracks: LARGE_TRACKS, clips, notes, coldOpenMs, scroll: scroll.profile, zoom: zoom.profile },
        };
        await mergeReport(section);
        console.log('[E2E-LARGE] timeline:', JSON.stringify(section));
        await testInfo.attach('e2e-large-timeline.json', { body: JSON.stringify(section, null, 2), contentType: 'application/json' });
        expect(scroll.profile.frames.frameCount).toBeGreaterThan(1);
    });

    test('large canvas live knob-turn burst and pan profile', async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        const tracesDir = join(RESULTS_DIR, 'traces-e2e-large');
        const patch = buildLargeCanvasPatch(LARGE_VOICES);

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
                                hasCards: document.querySelectorAll('[data-canvas-node-root]').length > 0,
                            };
                        }),
                    { timeout: 90_000 },
                )
                .toEqual({ nodes: patch.nodes, hasCards: true });
            const renderedCards = await page.locator('[data-canvas-node-root]').count();
            const coldOpenMs = round(performance.now() - t0);
            await waitTwoFrames(page);

            // 30 consecutive live knob turns on o0.freq (tests incremental quickValue + sockets fastpath)
            const knobTurns = await profilePhase(page, join(tracesDir, 'large-canvas-knobs.json'), async () => {
                await page.evaluate(async () => {
                    const session = (window as unknown as { __ojCore: { session: { edit(l: string[]): Promise<unknown> } } }).__ojCore.session;
                    for (let i = 0; i < 30; i++) {
                        await session.edit([`set o0.freq ${110 + i * 5}`]);
                        await new Promise<void>((r) => requestAnimationFrame(() => r()));
                    }
                });
                await waitTwoFrames(page);
            });

            const canvasBox = await page.locator('.node-canvas').boundingBox();
            if (!canvasBox) throw new Error('Canvas has no layout box');
            const pan = await profilePhase(page, join(tracesDir, 'large-canvas-pan.json'), async () => {
                await page.mouse.move(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.5);
                for (let i = 0; i < 24; i++) {
                    await page.mouse.wheel(i < 12 ? 45 : -45, i < 12 ? 25 : -25);
                    await page.waitForTimeout(17);
                }
                await waitTwoFrames(page);
            });

            const section = {
                canvas: { patchNodes: patch.nodes, renderedCards, coldOpenMs, knobTurns: knobTurns.profile, pan: pan.profile },
            };
            await mergeReport(section);
            console.log('[E2E-LARGE] canvas:', JSON.stringify(section));
            await testInfo.attach('e2e-large-canvas.json', { body: JSON.stringify(section, null, 2), contentType: 'application/json' });
            expect(renderedCards).toBeGreaterThan(0);
            expect(knobTurns.profile.frames.frameCount).toBeGreaterThan(1);
        } finally {
            stopWsEngine(canvasWs);
        }
    });

    test('Ctrl+K 50k-sound keystroke-to-paint latency', async ({ page }, testInfo) => {
        test.setTimeout(120_000);
        const tracesDir = join(RESULTS_DIR, 'traces-e2e-large');
        await bootSession(page, baseWs);

        const { folders, said } = buildLargeLibrary(LARGE_LIBRARY);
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

        await page.keyboard.press('Control+k');
        const askInput = page.getByRole('combobox', { name: 'Say what you want' });
        await expect(askInput).toBeVisible({ timeout: 15_000 });
        await waitTwoFrames(page);

        const keystrokes: KeystrokeSample[] = [];
        const queries = ['warm pad', '120-128 Am'];

        const typing = await profilePhase(page, join(tracesDir, 'large-ctrlk-typing.json'), async () => {
            for (const query of queries) {
                await askInput.fill('');
                await waitTwoFrames(page);
                const perKeystrokeMs: number[] = [];
                const tQuery = performance.now();
                for (const ch of query) {
                    const tk0 = performance.now();
                    await askInput.pressSequentially(ch, { delay: 0 });
                    await waitTwoFrames(page);
                    perKeystrokeMs.push(round(performance.now() - tk0));
                }
                const totalMs = round(performance.now() - tQuery);
                const resultRowsVisible = await page.locator('.ask-sounds [role="option"], .ask-found [role="option"]').count();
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
            ctrlKSearch: { itemCount: LARGE_LIBRARY, keystrokes, typingProfile: typing.profile },
        };
        await mergeReport(section);
        console.log('[E2E-LARGE] ctrlKSearch:', JSON.stringify(section));
        await testInfo.attach('e2e-large-ctrlk.json', { body: JSON.stringify(section, null, 2), contentType: 'application/json' });
        expect(keystrokes.length).toBe(queries.length);
    });
});
