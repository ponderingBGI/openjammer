import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { openTestPatch } from './helpers/newFromExample';
import { assertAudiblePeak, decodeWav } from './helpers/audio';
import { openCard } from './helpers/openCard';
import { expect, test } from './helpers/coreTest';
import { showArrangement, showCanvas, touchPage } from './journeys/coreSupport';
import { keyboardOn } from './helpers/keyboardOn';
import { loadSound } from './helpers/loadSound';

/**
 * The engine in the page (`?core=web`, plan step A13): no engine on the
 * computer. The page fetches and checks `public/core-web/`, starts the engine
 * on its audio thread, and the canvas shows the patch the app starts with through the
 * same adapter as for a served patch. A value change is heard, and undo
 * takes it back, in the engine and in the sound.
 *
 * Its project is the page's own (step 2): kept in the page's files as it is
 * edited, back after a reload with its layout, even when the last write was
 * cut short; with every step to go back to; read only in a second tab; and
 * still playing, with a pill that says so, when the page may keep no files.
 *
 * Its sounds are the project's too (step 3): a sample loaded on a node is
 * kept beside the project and is there after a reload; and the song this
 * browser kept before the core comes in by itself, once, as a project of
 * its own, the old data left as it was (step 8).
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** The patch the app starts with (`core/examples/start.oj`): a keyboard, a synth, the speakers. */
const START = ['keys', 'synth', 'out'];

/** How loud the engine's node plays now: the RMS of a few blocks, read off an analyser beside it. */
async function loudness(page: import('@playwright/test').Page): Promise<number> {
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

test('with the keyboard on a key is a note, on the page\'s own engine; a change is heard and undone', async ({ page }, testInfo) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const sockets: string[] = [];
    page.on('websocket', (socket) => sockets.push(socket.url()));
    await page.goto('/?core=web');

    const node = (id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
    for (const id of START) await expect(node(id)).toBeVisible({ timeout: 30_000 });

    // Nothing is clicked first: a key pressed is the touch a browser asks for.
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    // While all is well nothing is said about the sound.
    await expect(page.getByTestId('core-audio')).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath('playing.png') });

    // The synth's level down to nothing: the engine takes it and the page goes quiet.
    await openCard(page, 'synth');
    const level = node('synth').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('Home');
    const levelNow = () =>
        page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('synth')?.sets.get('level'));
    await expect.poll(levelNow).toBe('0');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);

    // Ctrl+Z: the engine's own undo, and the sound is back.
    await page.keyboard.press('Control+z');
    await expect.poll(levelNow).toBeUndefined();
    // The Z of Ctrl+Z let the held key go: press it again.
    await page.keyboard.up('KeyZ');
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await page.keyboard.up('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);

    // Nothing left the page: no socket was opened, and nothing went wrong.
    expect(sockets).toEqual([]);
    expect(errors).toEqual([]);
});

type Page = import('@playwright/test').Page;

const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);

/** What the engine's session holds of a node: a value, or its place on the canvas. */
const levelOf = (page: Page) =>
    page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('synth')?.sets.get('level'));
const placeOf = (page: Page) =>
    page.evaluate(() => {
        const sets = (window as unknown as { __ojCore: { session: { layout: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.layout.nodes.get('synth')?.sets;
        return sets ? `${sets.get('x')},${sets.get('y')}` : null;
    });

/**
 * Where the synth stands once the drag is over: a drag sends its place more
 * than once, and the last may come after the first is seen, so the place is
 * read until it has not changed for half a second.
 */
async function settledPlace(page: Page): Promise<string> {
    let last: string | null = null;
    let since = 0;
    await expect
        .poll(
            async () => {
                const now = await placeOf(page);
                if (now === null || now !== last) {
                    last = now;
                    since = Date.now();
                    return false;
                }
                return Date.now() - since >= 500;
            },
            { intervals: [100], timeout: 10_000 },
        )
        .toBe(true);
    return last!;
}

async function opened(page: Page) {
    for (const id of START) await expect(node(page, id)).toBeVisible({ timeout: 30_000 });
}

/** Turn the synth all the way down, from its dial. */
async function quieten(page: Page) {
    await openCard(page, 'synth');
    const level = node(page, 'synth').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('Home');
    await expect.poll(() => levelOf(page)).toBe('0');
}

/** Drag the synth's card by its top edge. */
async function moveSynth(page: Page, dx: number, dy: number) {
    const box = (await node(page, 'synth').boundingBox())!;
    await page.mouse.move(box.x + 20, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(box.x + 20 + dx, box.y + 10 + dy, { steps: 8 });
    await page.mouse.up();
}

test('the project is kept as it is edited: a reload brings the value and the layout back, even after a write cut short', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    await expect(page.getByTestId('web-project-name')).toHaveText('Untitled');

    await quieten(page);
    await moveSynth(page, 120, 80);
    const place = await settledPlace(page);

    await page.reload();
    await opened(page);
    expect(await levelOf(page)).toBe('0');
    expect(await placeOf(page)).toBe(place);
    // Nothing says saving went well: there is nothing to say.
    await expect(page.getByTestId('web-save-pill')).toHaveCount(0);

    // A write cut short: half a line at the end of the log, as a tab closed mid-write leaves it.
    await page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const projects = await (await root.getDirectoryHandle('openjammer-core')).getDirectoryHandle('projects');
        for await (const [, handle] of (projects as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
            if (handle.kind !== 'directory') continue;
            const log = await (handle as FileSystemDirectoryHandle).getFileHandle('log');
            const writable = await log.createWritable({ keepExistingData: true });
            await writable.seek((await log.getFile()).size);
            await writable.write('p 9999999999999.0@cut set synth.lev');
            await writable.close();
        }
    });
    await page.reload();
    await opened(page);
    expect(await levelOf(page)).toBe('0');
    expect(await placeOf(page)).toBe(place);

    // Back to the start: the synth is heard again, and the steps since wait, also after a reload.
    await page.getByRole('button', { name: 'History' }).click();
    await page.getByRole('button', { name: 'The start' }).click();
    await page.getByRole('button', { name: 'Work from here' }).click();
    await expect.poll(() => levelOf(page)).toBeUndefined();
    await expect.poll(async () => (await asked(page, 'steps')).some((line) => line.includes('"k":"at"'))).toBe(true);
    await page.evaluate(() => (window as unknown as { __ojWebCore: { saved(): Promise<unknown> } }).__ojWebCore.saved());
    await page.reload();
    await opened(page);
    expect(await levelOf(page)).toBeUndefined();
    await page.getByRole('button', { name: 'Back to now' }).click();
    await expect.poll(() => levelOf(page)).toBe('0');
    expect(errors).toEqual([]);
});

test('a second tab on the project opens it read only and changes nothing', async ({ page, context }) => {
    await page.goto('/?core=web');
    await opened(page);
    await quieten(page);

    const second = await context.newPage();
    await second.goto('/?core=web');
    await opened(second);
    const pill = second.getByTestId('web-save-pill');
    await expect(pill).toHaveText('Read only');
    await expect(pill).toHaveAccessibleDescription(/another tab/i);
    // An edit there is refused by its engine: the value stays, here and in the first tab.
    await openCard(second, 'synth');
    const level = node(second, 'synth').getByRole('slider', { name: 'level' });
    await level.focus();
    await level.press('End');
    await second.waitForTimeout(500);
    expect(await levelOf(second)).toBe('0');
    expect(await levelOf(page)).toBe('0');
    await expect(page.getByTestId('web-save-pill')).toHaveCount(0);

    // The first tab closed, the project is this tab's again on its next load.
    await page.close();
    await second.reload();
    await opened(second);
    await expect(second.getByTestId('web-save-pill')).toHaveCount(0);
});

test('with no files for the page, it still plays and says once that it cannot save', async ({ page }) => {
    await page.addInitScript(() => {
        Object.defineProperty(StorageManager.prototype, 'getDirectory', { value: () => Promise.reject(new DOMException('The page may keep no files.', 'SecurityError')) });
    });
    const warned: string[] = [];
    page.on('console', (message) => message.type() === 'warning' && message.text().includes('cannot save') && warned.push(message.text()));
    await page.goto('/?core=web');
    await opened(page);
    const pill = page.getByTestId('web-save-pill');
    await expect(pill).toHaveText('Not saved');
    await expect(pill).toHaveAccessibleDescription(/keeps no files for a page\. A private window may be why/);
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await quieten(page);
    expect(warned).toHaveLength(1);
});

/** A short WAV: a tenth of a second of a 220 Hz tone, 16-bit mono. */
function toneWav(rate = 48000): Buffer {
    const frames = rate / 10;
    const wav = Buffer.alloc(44 + frames * 2);
    wav.write('RIFF', 0);
    wav.writeUInt32LE(36 + frames * 2, 4);
    wav.write('WAVEfmt ', 8);
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36);
    wav.writeUInt32LE(frames * 2, 40);
    for (let i = 0; i < frames; i++) wav.writeInt16LE(Math.round(16000 * Math.sin((2 * Math.PI * 220 * i) / rate)), 44 + i * 2);
    return wav;
}

type Session = { edit(lines: string[]): Promise<{ ok: boolean }>; missingBlobs(): Promise<unknown[] | null>; patch: { nodes: Map<string, { sets: Map<string, string> }> } };

/** The files kept beside the page's projects, by project: the names in each one's `blobs` folder. */
const keptBlobs = (page: Page) =>
    page.evaluate(async () => {
        const root = await navigator.storage.getDirectory();
        const projects = await (await root.getDirectoryHandle('openjammer-core')).getDirectoryHandle('projects');
        const names: string[] = [];
        for await (const [, handle] of (projects as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) {
            if (handle.kind !== 'directory') continue;
            const blobs = await (handle as FileSystemDirectoryHandle).getDirectoryHandle('blobs').catch(() => null);
            if (!blobs) continue;
            for await (const [name] of (blobs as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries()) names.push(name);
        }
        // One still being written stands beside its place under another name.
        return names.filter((name) => /^[0-9a-f]{64}$/.test(name));
    });

test('a sample loaded on a node is kept with the project and plays after a reload', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['node smp audio.sample', 'layout node smp place x=40 y=460']).then((a) => a.ok))).toBe(true);
    const slot = node(page, 'smp').locator('[data-sample-state]');
    await expect(slot).toHaveAttribute('data-sample-state', 'empty');

    await showCanvas(page);
    await loadSound(page, 'smp', { name: 'tone.wav', mimeType: 'audio/wav', buffer: toneWav() });
    await expect(slot).toHaveAttribute('data-sample-state', 'loaded');
    await expect(node(page, 'smp').locator('.sampler-clip')).toBeVisible();
    // Loaded once the engine holds the bytes; they were kept before it was given them.
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.missingBlobs())).toEqual([]);
    expect(await keptBlobs(page)).toHaveLength(1);
    const [hash] = await keptBlobs(page);

    await page.reload();
    await opened(page);
    await expect(node(page, 'smp')).toBeVisible();
    await expect(node(page, 'smp').locator('[data-sample-state]')).toHaveAttribute('data-sample-state', 'loaded');
    // Its shape is drawn from the bytes the page kept: they came back whole.
    await expect(node(page, 'smp').locator('.sampler-clip')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.missingBlobs())).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.patch.nodes.get('smp')?.sets.get('sample'))).toContain(`blob:${hash}`);
    // The patch names it, so opening again does not let it go.
    expect(await keptBlobs(page)).toEqual([hash]);
    expect(errors).toEqual([]);
});

test('the song this browser kept before comes in by itself, once, as a project of its own, the old data untouched', async ({ page }) => {
    const old = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'src', 'core', '__tests__', 'fixtures', 'old', 'sound-some.project.openjammer'), 'utf8')) as { graph: { nodes: Array<{ id: string }>; edges: Array<{ id: string }> } };
    // A sampler whose sample this browser's library does not have: the old file holds its name, not its sound.
    old.graph.nodes.push({ id: 'old-sampler', type: 'sampler', category: 'instruments', position: { x: 300, y: 600 }, data: { sampleId: 'lib-item-not-here', sampleName: 'not-here.wav', rootNote: 48 }, ports: [], parentId: null, childIds: [] } as { id: string });
    const kept = JSON.stringify({ state: { nodes: old.graph.nodes.map((n) => [n.id, n]), connections: old.graph.edges.map((e) => [e.id, e]) }, version: 2 });
    await page.addInitScript((text) => {
        if (!localStorage.getItem('openjammer-graph-v2')) localStorage.setItem('openjammer-graph-v2', text);
    }, kept);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    const offer = page.getByTestId('web-old-song');

    // The page brings it in on its first open and opens the new project.
    await expect(page.getByTestId('web-project-name')).toHaveText('Old song', { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session.patch.nodes.size ?? 0), { timeout: 30_000 }).toBeGreaterThan(3);
    await expect(offer).toHaveCount(0);
    // Its sample is not in this browser: what did not come is said once it opens.
    const report = page.getByRole('region', { name: 'Imported Old song' });
    await expect(report.getByRole('list', { name: 'Left behind' })).toBeVisible();
    await expect(report.getByRole('list', { name: 'Left behind' })).toContainText('not-here.wav');
    await report.getByRole('button', { name: 'Done' }).click();
    await expect(report).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('openjammer-graph-v2'))).toBe(kept);

    // It stays: the reload opens it again, and the old song is not offered twice.
    const nodes = await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.patch.nodes.size);
    await page.reload();
    await expect(page.getByTestId('web-project-name')).toHaveText('Old song', { timeout: 30_000 });
    await expect.poll(() => page.evaluate(() => (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session.patch.nodes.size ?? 0), { timeout: 30_000 }).toBe(nodes);
    await expect(offer).toHaveCount(0);
    // Said once: not again when it opens again.
    await expect(page.getByRole('region', { name: 'Imported Old song' })).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('openjammer-graph-v2'))).toBe(kept);
    expect(errors).toEqual([]);
});

const missingNow = (page: Page) => page.evaluate(() => (window as unknown as { __ojCore?: { session: Session } }).__ojCore?.session.missingBlobs() ?? null);

test('a project made from the sampler example plays its samples, and keeps them', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    await openTestPatch(page, 'sampler');
    await expect(page.getByTestId('web-project-name')).toHaveText('Sampler', { timeout: 30_000 });
    await expect(node(page, 'smp')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => missingNow(page)).toEqual([]);
    await touchPage(page);
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.005);
    expect(await keptBlobs(page)).toHaveLength(2);
    await page.reload();
    await expect(node(page, 'smp')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => missingNow(page)).toEqual([]);
    expect(errors).toEqual([]);
});

test('@journey J5 offline on the page engine: the installed page plays, keeps edits and starts an example with no network', async ({ page, context }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    await expect.poll(() => page.evaluate(async () => {
        if (!('serviceWorker' in navigator)) return false;
        await navigator.serviceWorker.ready;
        return true;
    }), { timeout: 30_000 }).toBe(true);
    // The first load installs the worker; the second is served by it.
    await page.reload();
    await expect.poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true);
    await opened(page);

    // The origin answers 503 to everything this context asks from now on (as in J5).
    await context.addCookies([{ name: 'oj_e2e_origin_outage', value: '1', url: page.url(), httpOnly: true, sameSite: 'Strict' }]);
    const probe = await context.request.get(page.url(), { failOnStatusCode: false });
    expect(probe.status()).toBe(503);

    await page.reload();
    await opened(page);
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);
    await quieten(page);
    await page.reload();
    await opened(page);
    expect(await levelOf(page)).toBe('0');

    // An example's samples come from the worker too.
    await openTestPatch(page, 'sampler');
    await expect(page.getByTestId('web-project-name')).toHaveText('Sampler', { timeout: 30_000 });
    await expect(node(page, 'smp')).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => missingNow(page)).toEqual([]);
    await expect(page.getByTestId('web-engine-pill')).toHaveCount(0);
    expect(errors).toEqual([]);
});

test('a page refuses an engine of another build, and offers a reload', async ({ page }) => {
    // The index as another deploy would have it: same files, other bytes.
    await page.route('**/core-web/index.json', async (route) => {
        const answer = await route.fetch();
        await route.fulfill({ response: answer, body: `${await answer.text()}\n` });
    });
    await page.goto('/?core=web');
    const reload = page.getByTestId('web-engine-reload');
    await expect(reload).toBeVisible({ timeout: 30_000 });
    await expect(reload).toHaveText('Reload');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toHaveCount(0);
});

test('in a browser that cannot move a file, a sample is still kept whole', async ({ page }) => {
    // As in browsers without FileSystemHandle.move: the blob is written in place.
    await page.addInitScript(() => {
        delete (FileSystemHandle.prototype as unknown as { move?: unknown }).move;
        delete (FileSystemFileHandle.prototype as unknown as { move?: unknown }).move;
    });
    await page.goto('/?core=web');
    await opened(page);
    expect(await page.evaluate(() => typeof (FileSystemFileHandle.prototype as unknown as { move?: unknown }).move)).toBe('undefined');
    await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['node smp audio.sample', 'layout node smp place x=40 y=460']));
    await showCanvas(page);
    await loadSound(page, 'smp', { name: 'tone.wav', mimeType: 'audio/wav', buffer: toneWav() });
    await expect(node(page, 'smp').locator('.sampler-clip')).toBeVisible();
    await expect.poll(() => missingNow(page)).toEqual([]);
    const [hash] = await keptBlobs(page);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    await page.reload();
    await opened(page);
    await expect.poll(() => missingNow(page)).toEqual([]);
    await expect(node(page, 'smp').locator('[data-sample-state]')).toHaveAttribute('data-sample-state', 'loaded');
});

/** A browser with MIDI devices of our own: plugged in, pulled out and played from the test. */
async function fakeMidi(page: import('@playwright/test').Page) {
    await page.addInitScript(() => {
        type Input = { name: string; state: string; onmidimessage: null | ((event: { data: Uint8Array }) => void) };
        const inputs = new Map<string, Input>();
        const access = { inputs, outputs: new Map(), onstatechange: null as null | (() => void) };
        Object.defineProperty(navigator, 'requestMIDIAccess', { value: async () => access });
        const query = navigator.permissions.query.bind(navigator.permissions);
        navigator.permissions.query = async (asked) => ((asked.name as string) === 'midi' ? { state: 'granted' } as PermissionStatus : query(asked));
        Object.assign(window, {
            __plug: (names: string[]) => {
                inputs.clear();
                for (const name of names) inputs.set(name, { name, state: 'connected', onmidimessage: null });
                access.onstatechange?.();
            },
            __send: (messages: number[][]) => {
                for (const input of inputs.values()) for (const bytes of messages) input.onmidimessage?.({ data: new Uint8Array(bytes) });
            },
        });
    });
    type Fake = { __plug: (names: string[]) => void; __send: (messages: number[][]) => void };
    return {
        plug: (...names: string[]) => page.evaluate((all) => (window as unknown as Fake).__plug(all), names),
        send: (...messages: number[][]) => page.evaluate((all) => (window as unknown as Fake).__send(all), messages),
    };
}

test('a controller plugged in where another was takes its place, and one undo gives it back', async ({ page }) => {
    const { plug } = await fakeMidi(page);
    await page.goto('/?core=web');
    await opened(page);
    await plug('Minilab3 MIDI');
    const minilab = node(page, 'keys').getByRole('group', { name: 'Arturia MiniLab 3' });
    await expect(minilab).toBeVisible();

    // `E` brings the device up to fill the canvas, and plays nothing; `Q` goes back.
    await page.setViewportSize({ width: 1600, height: 1200 });
    await openCard(page, 'keys');
    const wide = async () => (await node(page, 'keys').boundingBox())!.width;
    await expect.poll(wide).toBeGreaterThan(0);
    await page.waitForTimeout(500);
    const before = await wide();
    await page.keyboard.press('e');
    await expect.poll(wide).toBeGreaterThan(before * 1.2);
    await page.screenshot({ path: test.info().outputPath('minilab-close.png') });
    await page.keyboard.press('q');
    await expect.poll(async () => Math.abs((await wide()) - before)).toBeLessThan(2);
    await page.keyboard.press('Escape');

    await plug();
    await plug('Launchkey Mini MK3 MIDI Port');
    await expect(node(page, 'keys').getByText('Novation Launchkey Mini MK3')).toBeVisible();
    await page.keyboard.press('Control+z');
    // Shown again, and not plugged in.
    await expect(minilab).toBeVisible();
});

test('a keyboard plugged into an empty project is heard at the first key', async ({ page }) => {
    const { plug, send } = await fakeMidi(page);
    await page.goto('/?core=web');
    await opened(page);
    await page.mouse.click(5, 450);
    await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['del keys', 'del synth', 'del out']));
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(0);
    await plug('Minilab3 MIDI');
    await expect(page.locator('[data-device]')).toBeVisible();
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(3);
    expect(await loudness(page)).toBeLessThan(0.001);
    await send([0x90, 60, 100]);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    await send([0x80, 60, 0]);
    // One undo takes all of it away again. A knob leaves it at that, and who plays on is heard.
    await page.keyboard.press('Control+z');
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(0);
    await send([0xb0, 74, 80]);
    await page.waitForTimeout(500);
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(0);
    await send([0x90, 60, 100]);
    await expect.poll(() => loudness(page)).toBeGreaterThan(0.005);
    await send([0x80, 60, 0]);
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(3);
});

test('the pads of a controller play the drums, and its keys the instrument', async ({ page }) => {
    const { plug, send } = await fakeMidi(page);
    await page.goto('/?core=web');
    await opened(page);
    await page.mouse.click(5, 450);
    await plug('Minilab3 MIDI');
    const card = node(page, 'keys');
    await expect(card.locator('[data-device]')).toBeVisible();
    await expect(card.locator('[data-port-id="pads"]')).toHaveCount(0);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('drums');
    await page.keyboard.press('Enter');
    await expect(node(page, 'drums')).toBeVisible();
    await expect(card.locator('[data-port-id="pads"]')).toHaveCount(1);
    await page.keyboard.press('Escape');
    const wires = () => page.evaluate(() => [...(window as unknown as { __ojCore: { session: { patch: { wires: Map<string, string> } } } }).__ojCore.session.patch.wires].map(([to, from]) => `${from} -> ${to}`));
    await expect.poll(wires).toEqual(expect.arrayContaining(['keys.pads -> drums.notes', 'keys.notes -> synth.notes']));

    // The kit is a recording, and says while it is on its way.
    await expect(node(page, 'drums').locator('[data-sound]')).toHaveCount(0, { timeout: 30_000 });
    // Each is written into a lane of its own. The engine takes a kit a piece at a time while it sounds, so the first hit may come before all of it.
    await expect.poll(async () => {
        await send([0x99, 36, 110], [0x89, 36, 0]);
        return loudness(page);
    }).toBeGreaterThan(0.005);
    await send([0x90, 60, 100], [0x80, 60, 0]);
    await showArrangement(page);
    await expect(page.getByTestId('ink')).toHaveCount(2);
    // What is being played is stopped first, as a song is, and then played.
    await page.keyboard.press('Space');
    await expect(page.getByRole('group', { name: 'Transport' }).getByRole('button', { name: 'Play', exact: true })).toBeVisible();
    await page.keyboard.press('Space');
    await expect.poll(wires).toEqual(expect.arrayContaining([expect.stringMatching(/^keys\.pads -> track-\d+\.input$/), expect.stringMatching(/^keys\.notes -> track-\d+\.input$/)]));
    await page.keyboard.press('Space');
});

test('a MiniLab 3 looks like itself, and its faders and knobs turn the sound in both of its modes', async ({ page }) => {
    const { plug, send } = await fakeMidi(page);
    await page.goto('/?core=web');
    await opened(page);
    // A click: a browser plays nothing before one.
    await page.mouse.click(5, 450);
    await plug('Minilab3 MIDI');
    const face = node(page, 'keys').locator('[data-device]');
    await expect(face.locator('[data-control]')).toHaveCount(23);
    const at = (name: string) => face.getByRole('button', { name, exact: true }).evaluate((element) => Number((element as HTMLElement).style.getPropertyValue('--at')));
    // What the fader's cable carries in the engine, read off its output.
    const level = () => page.evaluate(() => {
        const { session } = (window as unknown as { __ojCore: { session: { watch(ref: string): unknown; values: Map<string, string> } } }).__ojCore;
        void session.watch('keys.f1');
        return Number(session.values.get('keys.f1'));
    });
    // The fader stands somewhere else than the loudness it turns: its first word moves nothing, and then it takes it along.
    await expect.poll(level).toBeCloseTo(1, 5);
    await send([0xb0, 14, 100]);
    await expect.poll(() => at('Fader 1')).toBeCloseTo(100 / 127, 2);
    expect(await level()).toBeCloseTo(1, 5);
    await send([0xb0, 14, 50]);
    await expect.poll(level).toBeCloseTo(0.5, 5);
    // Fader 1 sends 14 in the DAW mode and 82 in the Arturia mode; knob 7 sends 116 and 19.
    for (const [fader, knob, value] of [[14, 116, 127], [82, 19, 0], [14, 116, 64]] as const) {
        await send([0xb0, fader, value], [0xb0, knob, value]);
        await expect.poll(() => at('Fader 1')).toBeCloseTo(value / 127, 2);
        await expect.poll(() => at('Knob 7')).toBeCloseTo(value / 127, 2);
        await expect.poll(level).toBeCloseTo(value / 127, 1);
    }
    // Turned on the screen, the fader stays drawn where it really is, and where the dial was left is written down.
    await openCard(page, 'synth');
    const dial = node(page, 'synth').getByRole('slider', { name: /^level/i });
    await dial.focus();
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp');
    // Five presses, each a step of 0.04.
    await expect.poll(level).toBeCloseTo(64 / 127 + 0.2, 4);
    const left = await level();
    expect(await at('Fader 1')).toBeCloseTo(64 / 127, 2);
    const map = () => page.evaluate(() => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get('keys')!.sets.get('map')!);
    await expect.poll(async () => Number(/f1=[^ ]*~([\d.]+)/.exec(await map())?.[1])).toBeCloseTo(left, 4);
    // Its own arpeggiator repeats two held keys: the screen says so, and stops saying it when it stops.
    const screen = face.locator('.minilab3__screen');
    await expect(screen).toHaveText('Arturia');
    for (let i = 0; i < 4; i++) await send([0x90, 69, 71], [0x80, 69, 0], [0x90, 62, 83], [0x80, 62, 0]);
    await expect(screen).toHaveText('Arp on');
    await node(page, 'keys').screenshot({ path: test.info().outputPath('arpeggio.png') });
    await expect(screen).toHaveText('Arturia');
    // An octave up, off the keys that are drawn, too.
    for (let i = 0; i < 5; i++) await send([0x90, 81, 80], [0x80, 81, 0]);
    await expect(screen).toHaveText('Arp on');
    // Pad 3 of bank B, a pad's second job and the click of the main knob: none is a new control.
    await send([0x99, 46, 100], [0xb0, 107, 127], [0xb0, 118, 127]);
    await expect.poll(() => at('Pad 3')).toBeCloseTo(100 / 127, 2);
    await expect(face.locator('[data-control]')).toHaveCount(23);
});

test('a dial held while a knob moves takes that knob, off the dial it turned before, and one undo gives it back', async ({ page }) => {
    const { plug, send } = await fakeMidi(page);
    await page.goto('/?core=web');
    await opened(page);
    await plug('Minilab3 MIDI');
    await expect(node(page, 'keys').locator('[data-control]')).toHaveCount(23);
    const wires = () => page.evaluate(() => [...(window as unknown as { __ojCore: { model(): { patch: { wires: Map<string, string> } } } }).__ojCore.model().patch.wires].filter(([, from]) => from.startsWith('keys.k1') || from.startsWith('keys.k3')).map(([to, from]) => `${from} -> ${to}`));
    await expect.poll(wires).toEqual(['keys.k1 -> synth.attack']);
    const said = (id: string, port: string) => page.evaluate(([id, port]) => (window as unknown as { __ojCore: { session: { patch: { nodes: Map<string, { sets: Map<string, string> }> } } } }).__ojCore.session.patch.nodes.get(id!)!.sets.get(port!) ?? '', [id, port]);
    const place = async () => Number(/k1=[^ ]*~([\d.]+)/.exec(await said('keys', 'map'))?.[1]);
    const before = await place();
    await openCard(page, 'synth');
    const box = (await node(page, 'synth').getByRole('slider', { name: 'Room' }).boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    // Turned right before: it is not written down yet, and is where that dial stays.
    await send([0xb0, 74, 90], [0xb0, 74, 100], [0xb0, 74, 110]);
    await page.waitForTimeout(300);
    await page.mouse.down();
    for (const value of [10, 20, 30, 40, 50]) await send([0xb0, 74, value]);
    await expect.poll(wires).toEqual(['keys.k1 -> synth.room']);
    const left = Number(await said('synth', 'attack'));
    expect(left).toBeGreaterThan(before * 2);
    await page.mouse.up();
    await page.keyboard.press('Control+z');
    await expect.poll(wires).toEqual(['keys.k1 -> synth.attack']);
    expect(await place()).toBeCloseTo(left, 4);
});

test('the page asks for MIDI only on a click, and then the device takes the midi.in and plays', async ({ page }) => {
    // A browser with one MIDI device; every ask is counted.
    await page.addInitScript(() => {
        const input = { name: 'Test Keys', onmidimessage: null as null | ((event: { data: Uint8Array }) => void) };
        const target = window as unknown as { __midiAsked: number; __midiSend: (bytes: number[]) => void };
        target.__midiAsked = 0;
        target.__midiSend = (bytes) => input.onmidimessage?.({ data: new Uint8Array(bytes) });
        Object.defineProperty(navigator, 'requestMIDIAccess', {
            value: async () => {
                target.__midiAsked++;
                return { inputs: new Map([['1', input]]), outputs: new Map(), onstatechange: null };
            },
        });
    });
    await page.goto('/?core=web');
    await opened(page);
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['node m midi.in map="k1=74"', 'node inp audio.in', 'layout node m place x=40 y=420', 'layout node inp place x=420 y=420']).then((a) => a.ok))).toBe(true);
    await expect(node(page, 'm')).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { __midiAsked: number }).__midiAsked)).toBe(0);

    // The two new cards lie under the timeline: the canvas is moved up from under it.
    await page.mouse.move(640, 60);
    await page.mouse.wheel(0, 300);
    // No device of the page's own to choose: no control for the inputs that would choose one.
    await openCard(page, 'm');
    await expect(node(page, 'm').getByRole('slider', { name: /^device/i })).toHaveCount(0);
    await expect(node(page, 'm').getByRole('slider', { name: /^channel/i })).toHaveCount(1);
    await expect(node(page, 'm').getByRole('textbox', { name: /name/i })).toHaveCount(0);
    await expect(node(page, 'm').getByRole('textbox', { name: /map/i })).toHaveCount(0);
    // A microphone hangs still, and opens when a hand plucks its string.
    await expect(node(page, 'inp').getByRole('button', { name: /^Listen with/ })).toBeVisible();
    await expect(node(page, 'out')).toBeVisible();
    await expect(node(page, 'out').getByLabel('output device')).toHaveCount(0);

    await node(page, 'm').getByRole('button', { name: 'MIDI' }).click();
    // Asked once, and nothing is left to press.
    await expect(node(page, 'm').getByRole('button', { name: 'MIDI' })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { __midiAsked: number }).__midiAsked)).toBe(1);

    // Controller 74 at full from the device: the node's first knob reads it once the sound runs.
    await touchPage(page);
    await page.evaluate(() => (window as unknown as { __midiSend: (bytes: number[]) => void }).__midiSend([0xb0, 0x4a, 0x7f]));
    const knob = () => page.evaluate(async () => {
        const answer = await (window as unknown as { __ojCore: { session: { request(line: string): Promise<{ lines: Array<{ head: string; rest: string }> }> } } }).__ojCore.session.request('watch m.k1');
        return answer.lines.find((l) => l.head === 'value')?.rest ?? null;
    });
    await expect.poll(knob).toBe('m.k1 1');
    // The card is the device now: its name, and the knob that was turned.
    await expect(node(page, 'm').getByText('Test Keys')).toBeVisible();
    await expect(node(page, 'm').locator('[data-device] [data-control]')).toHaveCount(1);

    // Settings, Sound: the browser's sound, nothing to choose.
    await page.getByRole('button', { name: 'Settings' }).click();
    const settings = page.getByRole('region', { name: 'Settings' });
    await settings.getByRole('button', { name: /^Sound/ }).click();
    await expect(settings.getByText('This browser', { exact: true }).last()).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Devices' })).toHaveCount(0);
    await settings.getByRole('button', { name: 'All settings' }).click();
    await settings.getByRole('button', { name: /^Playing/ }).click();
    await expect(page.getByRole('slider', { name: 'Key velocity' })).toBeVisible();
});

test('the help says what a page cannot do, in a hover hint', async ({ page }) => {
    await page.addInitScript(() => localStorage.removeItem('openjammer:help-dismissed'));
    await page.goto('/?core=web');
    await opened(page);
    const help = page.getByRole('button', { name: 'Explain' });
    if (await help.isVisible()) await help.click();
    const chip = page.getByTestId('help-page-cannot');
    await expect(chip).toHaveText('In a browser');
    await expect(chip).not.toHaveAttribute('title', /./);
    // The words are the chip's description, and the explain card's when pointed at.
    await expect(chip).toHaveAccessibleDescription(/learns no control/);
    await chip.hover();
    await expect(page.locator('.oj-help__explain')).toContainText('The desktop app');
});

type SongSession = { request(line: string): Promise<{ ok: boolean; lines: Array<{ head: string; rest: string }> }>; kinds: Map<string, unknown>; edit(lines: string[]): Promise<{ ok: boolean }> };

/** What the engine in the page answers to a request, as its lines. */
const asked = (page: Page, line: string) =>
    page.evaluate((line) => (window as unknown as { __ojCore: { session: SongSession } }).__ojCore.session.request(line).then((a) => a.lines.map((l) => `${l.head} ${l.rest}`)), line);

/** Put Paper Sketch on the timeline, which writes it into the engine's song as any edit is written. */
const paperSketch = (page: Page) =>
    page.evaluate(() => (window as unknown as { __openjammerE2E: { setFixture(name: string): void } }).__openjammerE2E.setFixture('paperSketch'));

test('a song in a page: the arrangement is a surface, its tracks play on the patch, are kept, and the steps go back to before them', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: SongSession } }).__ojCore.session.kinds.has('timeline.track'))).toBe(true);
    await expect(page.locator('[data-surface-root="arrangement"]')).toBeVisible();
    // No sound of a pass and no agent in a page.
    await expect(page.getByRole('button', { name: 'Record audio' })).toHaveCount(0);
    await paperSketch(page);

    // The song is the engine's, beside the patch, with a timeline.track for each track.
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length, { timeout: 20_000 }).toBeGreaterThan(1);
    await expect.poll(async () => (await asked(page, 'patch')).filter((l) => l.includes(' timeline.track')).length).toBeGreaterThan(1);
    const tracks = (await asked(page, 'song')).filter((l) => / track /.test(l)).length;
    const first = /name="([^"]+)"/.exec((await asked(page, 'song')).find((l) => / track /.test(l))!)![1]!;
    await expect(page.getByRole('list', { name: 'Tracks' }).getByText(first, { exact: true }).first()).toBeVisible();

    // It plays on the patch's transport, and is heard.
    await asked(page, 'transport play');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.001);
    await asked(page, 'transport stop');

    // Kept as it was made: a reload brings the song back, on the surface the project was left on.
    await page.reload();
    await expect(page.locator('[data-surface-root="arrangement"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('list', { name: 'Tracks' }).getByText(first, { exact: true }).first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length).toBe(tracks);
    // The patch came back with it: every node it had, as the canvas showed them before the reload.
    await expect.poll(async () => (await asked(page, 'patch')).filter((l) => START.some((id) => l.startsWith(`is node ${id} `))).length).toBe(START.length);

    // The start is from before the song: going back to it takes the song away until the way back to now.
    await page.getByRole('button', { name: 'History' }).click();
    await page.getByRole('button', { name: 'The start' }).click();
    await page.getByRole('button', { name: 'Work from here' }).click();
    await expect.poll(async () => (await asked(page, 'song')).length).toBe(0);
    await expect.poll(async () => (await asked(page, 'patch')).filter((l) => l.includes(' timeline.track')).length).toBe(0);
    await page.getByRole('button', { name: 'Back to now' }).click();
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length).toBe(tracks);
    expect(errors).toEqual([]);
});

test('a recorder in a page records what is played; the take is dragged onto the canvas, in the library, and there after a reload', async ({ page }) => {
    test.setTimeout(60_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    const wired = await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['node rec audio.recorder', 'layout node rec place x=40 y=420', 'wire synth.audio -> rec.audio']).then((a) => a.ok));
    expect(wired).toBe(true);
    const card = node(page, 'rec');
    // The recorder lies under the timeline: the canvas is moved up from under it.
    await expect(card).toBeVisible();
    await page.mouse.move(640, 60);
    await page.mouse.wheel(0, 300);
    await openCard(page, 'rec');

    // A note, recorded for as long as the clock on the card says.
    await card.getByRole('button', { name: 'Record', exact: true }).click();
    await expect(card.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect(card.getByLabel('rec take length')).toHaveText('0:02', { timeout: 15_000 });
    await page.keyboard.up('KeyZ');
    await card.getByRole('button', { name: 'Stop', exact: true }).click();
    const take = card.getByText('Take 1', { exact: true });
    await expect(take).toBeVisible();
    await expect(card.getByLabel('rec take length')).toHaveText('0:02');

    // Dragged out, it is a player of these very bytes, and the engine has them all.
    await take.dragTo(page.locator('.node-canvas'), { targetPosition: { x: 900, y: 140 } });
    const sample = async () => (await asked(page, 'patch')).map((l) => /^is node (\S+) audio\.sample .*sample=(blob:[0-9a-f]{64}:rec\.wav)/.exec(l)).find(Boolean);
    await expect.poll(async () => Boolean(await sample())).toBe(true);
    const [, player, constant] = (await sample())!;
    await expect.poll(() => asked(page, 'missing')).toEqual([]);
    const hash = constant!.split(':')[1]!;
    const wav = Buffer.concat((await asked(page, `fetch ${hash}`)).filter((l) => l.startsWith('blob ')).map((l) => Buffer.from(l.split(' ')[4]!, 'base64')));
    expect(createHash('sha256').update(wav).digest('hex')).toBe(hash);
    expect(wav.toString('latin1', 8, 16)).toBe('WAVEfmt ');
    let loudest = 0;
    for (let at = 44; at < wav.length; at += 4) loudest = Math.max(loudest, Math.abs(wav.readFloatLE(at)));
    expect(loudest).toBeGreaterThan(0.01);
    if (process.env.OJ_SHOT) await page.screenshot({ path: process.env.OJ_SHOT });

    // Alone through the speakers, it sounds.
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.001);
    await asked(page, 'node heard audio.out');
    await asked(page, `wire ${player}.audio -> heard.audio`);
    await asked(page, `fire ${player}.play`);
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.001);

    // It is a sound of the project from now on, under the recorder's name, whether the patch names it or not.
    await asked(page, `del ${player}`);
    await expect.poll(async () => (await page.evaluate(() => (window as unknown as { __ojWebCore: { saved(): Promise<{ written: boolean | null }> } }).__ojWebCore.saved())).written).toBe(true);
    await page.reload();
    await opened(page);
    expect((await asked(page, 'blobs')).some((l) => l.startsWith(`stored ${hash} ${wav.length} here`))).toBe(true);
    await page.getByRole('button', { name: 'Settings' }).hover();
    await page.getByRole('button', { name: 'Library', exact: true }).click();
    await expect(page.getByText('rec', { exact: true }).first()).toBeVisible();
    if (process.env.OJ_SHOT) await page.screenshot({ path: process.env.OJ_SHOT.replace('.png', '-library.png') });
    expect(errors).toEqual([]);
});

test('a song in a page is exported as sound in a worker of its own, and downloaded, while it plays on', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await opened(page);
    await quieten(page);
    await paperSketch(page);
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / clip /.test(l)).length, { timeout: 20_000 }).toBeGreaterThan(0);
    // Nothing leaves the page while it renders.
    const away: string[] = [];
    page.on('request', (request) => {
        if (new URL(request.url()).origin !== new URL(page.url()).origin && !request.url().startsWith('blob:') && !request.url().startsWith('data:')) away.push(request.url());
    });

    await page.evaluate(() => window.dispatchEvent(new Event('openjammer:export-as')));
    const dialog = page.getByRole('region', { name: 'Export song as' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('tablist', { name: 'Export format' }).getByRole('tab', { name: 'FLAC' }).click();
    await dialog.getByRole('tablist', { name: 'Bit depth' }).getByRole('tab', { name: '16-bit' }).click();
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Export song' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.flac$/);
    const bytes = readFileSync(await file.path());
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('fLaC');
    const report = dialog.getByLabel('Export statistics');
    await expect(report).toBeVisible();
    await expect(report.getByText(file.suggestedFilename())).toBeVisible();
    await expect(report.getByText(/^-\d+\.\d LUFS$/)).toBeVisible({ timeout: 15_000 });
    // The engine that plays is still there, and nothing went anywhere.
    expect((await asked(page, 'song')).length).toBeGreaterThan(0);
    expect(away).toEqual([]);
    expect(errors).toEqual([]);
});

test('the song and each of its tracks are one download, all files as long as the song', async ({ page }) => {
    await page.goto('/?core=web');
    await opened(page);
    await quieten(page);
    await paperSketch(page);
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / clip /.test(l)).length, { timeout: 20_000 }).toBeGreaterThan(0);
    // Held, the button offers what else there is, and writes nothing yet.
    await page.getByRole('button', { name: 'Export song', exact: true }).click({ delay: 700 });
    const dialog = page.getByRole('region', { name: 'Export song as' });
    await dialog.getByRole('tab', { name: 'Each track' }).click();
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Export song' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.zip$/);
    const held = Object.entries(unzipSync(readFileSync(await file.path())));
    const folder = file.suggestedFilename().slice(0, -'.zip'.length);
    expect(held.length).toBeGreaterThan(1);
    expect(held[0]![0]).toBe(`${folder}/${folder}.wav`);
    // The notes, for a program that is to play them itself.
    const [midi, notes] = held.pop()!;
    expect(midi).toBe(`${folder}/${folder}.mid`);
    expect(new TextDecoder().decode(notes.subarray(0, 4))).toBe('MThd');
    for (const [name] of held.slice(1)) expect(name).toMatch(/\/\d\d .+\.wav$/);
    for (const [, bytes] of held) {
        expect(new TextDecoder().decode(bytes.subarray(0, 4))).toBe('RIFF');
        expect(bytes.length).toBe(held[0]![1].length);
    }
});

test('a step sequencer is in the song that is exported, and is over with it', async ({ page }) => {
    await page.goto('/?core=web');
    await opened(page);
    await quieten(page);
    await paperSketch(page);
    // The song is there once its last track is heard.
    await expect.poll(async () => (await asked(page, 'patch')).some((l) => l.includes('-> t2-out.audio')), { timeout: 20_000 }).toBe(true);
    // Only the steps reach the speakers, and they go round for as long as the transport plays.
    expect(await page.evaluate(() => {
        const { session } = (window as unknown as { __ojCore: { session: { edit: Session['edit']; patch: { nodes: Map<string, { kind: string }>; wires: Map<string, string> } } } }).__ojCore;
        const { nodes, wires } = session.patch;
        const heard = [...wires.keys()].filter((to) => nodes.get(to.split('.')[0]!)?.kind === 'audio.out');
        return session.edit([
            ...heard.map((to) => `unwire ${to}`),
            'node steps note.steps beats=0.5 s1=60 s3=64 s5=67 s7=72', 'node lead audio.poly', 'node lead-out audio.out',
            'wire steps.notes -> lead.notes', 'wire lead.audio -> lead-out.audio',
        ]).then((answer) => answer.ok);
    })).toBe(true);
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await page.getByRole('button', { name: 'Export song' }).click();
    const bytes = readFileSync(await (await download).path());
    const wav = decodeWav(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    assertAudiblePeak(wav);
    // The song is 64 beats at 84 BPM: what comes after is the last step ringing out, and a quarter of a second of quiet.
    const song = (64 * 60) / 84;
    expect(wav.durationSeconds).toBeGreaterThan(song);
    expect(wav.durationSeconds).toBeLessThan(song + 1);
});

test('a song goes to another program as one project, with the sound of each track and its notes', async ({ page }) => {
    await page.goto('/?core=web');
    await opened(page);
    await quieten(page);
    await paperSketch(page);
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / clip /.test(l)).length, { timeout: 20_000 }).toBeGreaterThan(0);
    await page.evaluate(() => window.dispatchEvent(new Event('openjammer:export-as')));
    const dialog = page.getByRole('region', { name: 'Export song as' });
    await dialog.getByRole('tab', { name: 'Other program' }).click();
    const download = page.waitForEvent('download', { timeout: 60_000 });
    await dialog.getByRole('button', { name: 'Export song' }).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.dawproject$/);
    const held = unzipSync(readFileSync(await file.path()));
    const project = new TextDecoder().decode(held['project.xml']);
    const sounds = Object.keys(held).filter((name) => name.endsWith('.wav'));
    expect(sounds.length).toBeGreaterThan(0);
    for (const name of sounds) {
        expect(project).toContain(`path="${name}"`);
        expect(new TextDecoder().decode(held[name]!.subarray(0, 4))).toBe('RIFF');
    }
    expect(project).toContain('<Note ');
});

test('a sound the song plays is decoded in a worker of its own, and the audio thread is given it decoded', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const workers: string[] = [];
    page.on('worker', (worker) => workers.push(worker.url()));
    await page.goto('/?core=web');
    await opened(page);
    await quieten(page);
    // A sound the project keeps: loaded on a node.
    expect(await page.evaluate(() => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit(['node smp audio.sample', 'layout node smp place x=40 y=460']).then((a) => a.ok))).toBe(true);
    await loadSound(page, 'smp', { name: 'tone.wav', mimeType: 'audio/wav', buffer: toneWav() });
    await expect.poll(() => keptBlobs(page)).toHaveLength(1);
    const [hash] = await keptBlobs(page);

    // What the canvas asks of a file dropped on a track: its length and peaks, decoded off the audio thread.
    // The file is there a moment before the door knows of it.
    await expect.poll(async () => (await asked(page, `song sound ${hash}`)).find((l) => l.startsWith(`sound ${hash} `)) ?? '').toMatch(/ frames=4800 rate=48000 channels=1 peaks="/);
    expect(workers.some((url) => url.includes('ojEngineWorker'))).toBe(true);

    // A song that plays it, and a sound the project does not hold.
    await paperSketch(page);
    await expect.poll(async () => (await asked(page, 'song')).filter((l) => / track /.test(l)).length, { timeout: 20_000 }).toBeGreaterThan(0);
    const track = /\bnode (\S+) track( |$)/.exec((await asked(page, 'song')).find((l) => /\bnode \S+ track( |$)/.test(l))!)![1]!;
    const gone = 'e'.repeat(64);
    await page.evaluate(() => {
        const core = window as unknown as { __ojCore: { session: { on(event: 'problem', told: (text: string) => void): void } }; __problems: string[] };
        core.__problems = [];
        core.__ojCore.session.on('problem', (text) => core.__problems.push(text));
    });
    for (const line of [
        `song node tonea audio sound=blob:${hash}:tone.wav`,
        `song node tonec clip track="${track}" source="tonea"`,
        `song node gonea audio sound=blob:${gone}:gone.wav`,
        `song node gonec clip track="${track}" source="gonea"`,
    ])
        expect((await asked(page, line)).some((l) => l.startsWith('undo '))).toBe(true);
    // The engine that plays is given the kept one decoded; the other is missing, and offered to be found, by its name.
    await expect.poll(() => asked(page, 'missing'), { timeout: 20_000 }).toEqual([`missing blob:${gone}`]);
    // Its clip says so where it lies, and nothing else does.
    await expect(page.locator('.arrangement-clip.is-lost')).toHaveCount(1);
    expect(await page.evaluate(() => (window as unknown as { __problems: string[] }).__problems)).toEqual([]);
    await page.getByRole('button', { name: /^Find / }).click();
    const panel = page.getByRole('region', { name: 'Missing samples' });
    await expect(panel.getByText('gone.wav')).toBeVisible();
    await expect(panel.getByText('In the song')).toBeVisible();
    expect(errors).toEqual([]);
});

test('an engine that stops is said as No engine and plays silence', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const said: string[] = [];
    page.on('console', (message) => said.push(message.text()));
    await page.goto('/?core=web');
    await opened(page);
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeGreaterThan(0.01);

    // The engine throws on its audio thread (bytes that are not bytes stand in for a trap): it stops for good.
    await page.evaluate(() => (window as unknown as { __ojWebCore: { node: AudioWorkletNode } }).__ojWebCore.node.port.postMessage({ type: 'give', hash: 'x', bytes: null }));
    await expect(page.getByTestId('web-engine-pill')).toHaveText('No engine');
    await expect.poll(() => loudness(page), { timeout: 10_000 }).toBeLessThan(0.0001);
    expect(said.some((line) => line.includes('[core] the engine in this page stopped'))).toBe(true);
    expect(errors).toEqual([]);
});
