import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { engineEnv, OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * A node written in kind.sig on a served patch, in the desktop app's page:
 * the engine is the real `oj`, and the app is a fake bridge (`window.__TAURI__`)
 * that records what the page asks of it. Its write and read go to the kind's
 * folder beside the patch, as the app's `core_write_kind` and `core_read_kind`
 * do, so the engine sees each version; its Allow answers `yes` and grants
 * nothing. Everything the spec writes is in its own output folder: the patch,
 * the kinds, the engine's grants and caches.
 *
 * The journey: the node shows Allow, and pressing it asks the app; E shows the
 * source, Ctrl+Enter writes it, and a version that does not build makes the
 * pill "Doesn't build", which opens the source at the line; a fixed version
 * builds and waits to be allowed again; Q leaves.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
});

const PORTS = 'kind made.wob\nin  audio stream\nin  rate value default=2 min=0.1 max=20 unit=Hz\nout audio stream fail=bypass\n';
const GOOD = 'let lfo = 0.5 + 0.5 * sine(rate)\naudio = lowpass(audio, 200 + 3000 * lfo, 2)\n';

test('a written node: Allow asks the app, its source is edited in place, and a version that does not build says so at its line', async ({ page }, testInfo) => {
    const dir = testInfo.outputPath('project');
    const folder = join(dir, 'kinds', 'made.wob');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'kind.oj'), PORTS);
    writeFileSync(join(folder, 'kind.sig'), GOOD);
    const patch = join(dir, 'set.oj');
    writeFileSync(patch, 'node s audio.sine freq=220 level=0.3\nnode w made.wob\nnode out audio.out\nwire s.audio -> w.audio\nwire w.audio -> out.audio\n');
    writeFileSync(`${patch}.layout`, 'node s place x=0 y=0\nnode w place x=320 y=0\nnode out place x=700 y=0\n');
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    // The patch by its name in its folder: its socket's path (`set.oj.sock`) stays short under a deep output folder.
    engine = spawn(OJ!, ['serve', 'set.oj', '--ws', '127.0.0.1:0', '--device', 'null'], {
        cwd: dir,
        stdio: 'ignore',
        env: engineEnv({ OJ_GRANTS: join(dir, 'grants'), OJ_BUILT: join(dir, 'built'), OJ_STORE: '', OJ_TRUST: 'open' }),
    });
    await expect.poll(() => readDoor().includes(' '), { timeout: 20_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];

    // The app's write and read, beside the patch and nowhere else: the kind's folder only.
    await page.exposeFunction('__ojWriteKind', (kind: string, ports: string, source: string) => {
        if (kind !== 'made.wob') throw new Error(`the spec writes made.wob only, not ${kind}`);
        writeFileSync(join(folder, 'kind.sig'), source);
        writeFileSync(join(folder, 'kind.oj'), ports);
    });
    await page.exposeFunction('__ojReadKind', (kind: string) => {
        if (kind !== 'made.wob') throw new Error(`there is no kinds/${kind} beside the patch`);
        return { ports: readFileSync(join(folder, 'kind.oj'), 'utf8'), source: readFileSync(join(folder, 'kind.sig'), 'utf8'), language: 'sig' };
    });
    await page.addInitScript(() => {
        const w = window as unknown as {
            __asked: Array<{ command: string; args?: Record<string, unknown> }>;
            __ojWriteKind: (kind: string, ports: string, source: string) => Promise<void>;
            __ojReadKind: (kind: string) => Promise<{ ports: string; source: string; language: string }>;
        };
        w.__asked = [];
        const invoke = async (command: string, args?: Record<string, unknown>) => {
            // Asked once as the page starts, whatever is done here.
            if (command === 'core_plugin_list' || command === 'core_plugin_files' || command === 'core_plugins_installed') return [];
            w.__asked.push({ command, args });
            if (command === 'core_allow_written') return 'yes';
            if (command === 'core_write_kind') return w.__ojWriteKind(String(args?.kind), String(args?.ports), String(args?.source)).then(() => null);
            if (command === 'core_read_kind') return w.__ojReadKind(String(args?.kind));
            return null;
        };
        Object.assign(window, { __TAURI__: { core: { invoke }, event: { listen: async () => () => {} } } });
    });
    const asked = () => page.evaluate(() => (window as unknown as { __asked: Array<{ command: string; args?: Record<string, unknown> }> }).__asked.filter((a) => a.command.startsWith('core_')));

    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const node = page.locator('[data-canvas-node-root="w"]');
    const allow = node.locator('[data-written="allow"]');

    // Not allowed yet: the face as usual, and one pill, Allow.
    await expect(allow).toBeVisible({ timeout: 30_000 });
    await expect(allow).toHaveText('Allow');
    await expect(node.locator('[data-written]')).toHaveCount(1);
    await page.screenshot({ path: testInfo.outputPath('allow.png') });
    await allow.click();
    await expect.poll(asked).toEqual([{ command: 'core_allow_written', args: { kind: 'made.wob' } }]);

    // Enter on the selected node asks too.
    await node.locator('.oj-node__header').click({ position: { x: 12, y: 10 } });
    await page.keyboard.press('Enter');
    await expect.poll(async () => (await asked()).length).toBe(2);

    // E: the source in place of the face, read through the app.
    await page.keyboard.press('e');
    const source = node.getByRole('textbox', { name: 'w source' });
    await expect(source).toHaveValue(GOOD);
    await expect(node.locator('[data-written-port]')).toHaveText(['audio', 'rate', '→audio']);
    expect((await asked())[2]).toEqual({ command: 'core_read_kind', args: { kind: 'made.wob' } });

    // A version that does not build, saved with Ctrl+Enter: the engine says why, on the node, at its line.
    const broken = GOOD.replace('200 + 3000 * lfo', '200 + 3000 * lfoo');
    await source.fill(broken);
    await source.press('Control+Enter');
    await expect.poll(async () => (await asked()).filter((a) => a.command === 'core_write_kind')).toEqual([
        { command: 'core_write_kind', args: { kind: 'made.wob', ports: PORTS, source: broken, language: 'sig' } },
    ]);
    const pill = node.locator('[data-written="broken"]');
    await expect(pill).toHaveText('Doesn’t build', { timeout: 20_000 });
    await expect(node.locator('[data-written-error="2"]')).toContainText("there is no 'lfoo'");
    await expect(node.locator('.core-written__bad')).toHaveAttribute('data-written-line', '2');
    // No toast says it again (the engine's other problems, such as a build without MIDI devices, still are toasts).
    await expect(page.locator('[data-sonner-toast]').filter({ hasText: /did not compile|made\.wob/ })).toHaveCount(0);
    await expect(page.getByText(/did not compile/)).toHaveCount(0);

    // Q leaves; the pill opens the source again, at the line.
    await source.press('Escape');
    await page.keyboard.press('q');
    await expect(source).toHaveCount(0);
    await pill.click();
    await expect(source).toBeFocused();
    const caret = await source.evaluate((field) => (field as HTMLTextAreaElement).selectionStart);
    expect(caret).toBe(broken.indexOf('lfoo'));
    await page.screenshot({ path: testInfo.outputPath('source-error.png') });

    // Fixed: it builds, and waits to be allowed again.
    await source.fill(GOOD.replace('2)', '3)'));
    await source.press('Control+Enter');
    await expect(pill).toHaveCount(0, { timeout: 20_000 });
    await expect(node.locator('[data-written="allow"]')).toBeVisible({ timeout: 20_000 });
    expect(readFileSync(join(folder, 'kind.sig'), 'utf8')).toBe(GOOD.replace('2)', '3)'));
    // The page never allowed anything by itself: every allow was a press.
    expect((await asked()).filter((a) => a.command === 'core_allow_written')).toHaveLength(2);
});
