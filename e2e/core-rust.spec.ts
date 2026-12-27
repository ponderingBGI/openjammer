import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { engineEnv, OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * Rust nodes the assistant writes, in the desktop app's page: the engine is
 * the real `oj` (with the `rustc` on this computer for its `kind.rs` builds),
 * and the app is a stand-in bridge (`window.__TAURI__`) that keeps a Rust
 * state of its own, answers an install as the test says, sends
 * `core-rust-progress` when the test tells it, and writes the two files of a
 * kind into the kind's folder beside the patch, as `core_write_kind` does.
 * Everything the spec writes is in its own output folder.
 *
 * The journeys: the assistant's `write_node` in Rust after a no writes
 * nothing and says so; after a yes it waits for the install and then writes
 * `kind.rs`, whose node shows Allow. Settings, About: the Rust row follows the
 * app (None + Install, a filling pill + Cancel, Installed + size + Remove),
 * and says Unfenced where the compiler is not fenced in.
 */

/** Whether `rustc` here builds for wasm32, as `oj` needs for a `kind.rs`. */
const wasm32 = (() => {
    const run = spawnSync('rustc', ['--print', 'target-libdir', '--target', 'wasm32-unknown-unknown'], { encoding: 'utf8' });
    return run.status === 0 && run.stdout.trim() !== '' && existsSync(run.stdout.trim());
})();

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let engine: ChildProcess | null = null;

test.afterEach(() => {
    engine?.kill();
    engine = null;
});

const LP_PORTS = 'in audio stream\nin cutoff value default=1000 min=20 max=20000 unit=Hz\nout audio stream fail=bypass';
const LP = 'pub struct State { last: f32 }\n\npub fn process(state: &mut State, p: &Ports) {\n    let w = 6.2831855 * p.value(IN_CUTOFF) / p.sample_rate;\n    let k = w / (1.0 + w);\n    for (out, x) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        state.last += k * (x - state.last);\n        *out = state.last;\n    }\n}\n';

type Asked = Array<{ command: string; args?: Record<string, unknown> }>;
type RustState = Record<string, unknown> & { state: string; confined: boolean };

/** Serve a patch with the real oj, and open the page with the stand-in app. */
async function open(page: Page, dir: string, start: RustState) {
    mkdirSync(dir, { recursive: true });
    const patch = join(dir, 'set.oj');
    writeFileSync(patch, 'node s audio.sine freq=220 level=0.3\nnode out audio.out\nwire s.audio -> out.audio\n');
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', 'set.oj', '--ws', '127.0.0.1:0', '--device', 'null'], {
        cwd: dir,
        stdio: 'ignore',
        env: engineEnv({ OJ_GRANTS: join(dir, 'grants'), OJ_BUILT: join(dir, 'built'), OJ_STORE: '', OJ_TRUST: 'open' }),
    });
    await expect.poll(() => readDoor().includes(' '), { timeout: 20_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];

    // The app's write: the kind's folder beside the patch, and nothing else.
    await page.exposeFunction('__ojWriteKind', (kind: string, ports: string, source: string, language: string) => {
        if (!/^made\.[a-z]+$/.test(kind)) throw new Error(`not a written kind's id: ${kind}`);
        const folder = join(dir, 'kinds', kind);
        mkdirSync(folder, { recursive: true });
        writeFileSync(join(folder, language === 'rust' ? 'kind.rs' : 'kind.sig'), source);
        writeFileSync(join(folder, 'kind.oj'), ports);
    });
    await page.addInitScript((first: RustState) => {
        const w = window as unknown as {
            __asked: Asked;
            __rust: RustState;
            __installAnswer: string;
            __rustHeard: Set<(payload: unknown) => void>;
            __tellRust: (state: RustState) => void;
            __ojWriteKind: (kind: string, ports: string, source: string, language: string) => Promise<void>;
        };
        w.__asked = [];
        w.__rust = first;
        w.__installAnswer = 'yes';
        w.__rustHeard = new Set();
        w.__tellRust = (state) => {
            w.__rust = state;
            for (const heard of w.__rustHeard) heard({ payload: state });
        };
        const invoke = async (command: string, args?: Record<string, unknown>) => {
            // Asked once as the page starts, whatever is done here.
            if (command === 'core_plugin_list' || command === 'core_plugin_files' || command === 'core_plugins_installed') return [];
            w.__asked.push({ command, args });
            switch (command) {
                case 'core_rust_state':
                    return w.__rust;
                case 'core_rust_install':
                case 'core_rust_install_from_settings':
                    if (w.__installAnswer === 'yes') w.__tellRust({ state: 'installing', fraction: 0, confined: w.__rust.confined });
                    return w.__installAnswer;
                case 'core_rust_cancel':
                    w.__tellRust({ state: 'absent', confined: w.__rust.confined });
                    return 'cancelled';
                case 'core_rust_remove':
                    return 'no';
                case 'core_write_kind':
                    return w.__ojWriteKind(String(args?.kind), String(args?.ports), String(args?.source), String(args?.language)).then(() => null);
                case 'core_allow_written':
                    return 'no';
                default:
                    return null;
            }
        };
        const listen = async (event: string, handler: (e: unknown) => void) => {
            if (event !== 'core-rust-progress') return () => {};
            w.__rustHeard.add(handler);
            return () => w.__rustHeard.delete(handler);
        };
        Object.assign(window, { __TAURI__: { core: { invoke }, event: { listen } } });
    }, start);
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    await expect(page.locator('[data-canvas-node-root="s"]')).toBeVisible({ timeout: 30_000 });
}

const asked = (page: Page) => page.evaluate(() => (window as unknown as { __asked: Asked }).__asked.filter((a) => a.command.startsWith('core_')));
const tellRust = (page: Page, state: RustState) => page.evaluate((s) => (window as unknown as { __tellRust: (s: unknown) => void }).__tellRust(s), state);
const writeNode = (page: Page, args: Record<string, unknown>) => page.evaluate((a) => (window as unknown as {
    __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> };
}).__openjammerE2E.agentTool('write_node', a), args);

test('the assistant\'s Rust node: after a no nothing is written; after a yes it waits for the install, writes kind.rs, and its node shows Allow', async ({ page }, testInfo) => {
    test.skip(!wasm32, 'no rustc for wasm32 here: the engine cannot build a kind.rs');
    const dir = testInfo.outputPath('project');
    await open(page, dir, { state: 'absent', confined: true });
    const args = { name: 'lp', ports: LP_PORTS, source: LP, language: 'rust' };

    // No: nothing written, and the answer says so in a line that points to kind.sig.
    await page.evaluate(() => {
        (window as unknown as { __installAnswer: string }).__installAnswer = 'no';
    });
    const no = await writeNode(page, args);
    expect(no.ok).toBe(false);
    expect(no.text).toMatch(/^write_node: Rust is not installed: the person said no\. Write it in kind\.sig/);
    expect((await asked(page)).map((a) => a.command)).toEqual(['core_rust_state', 'core_rust_install']);
    expect(existsSync(join(dir, 'kinds', 'made.lp'))).toBe(false);

    // Yes: it waits for the install while the app says how far it is, then writes kind.rs.
    await page.evaluate(() => {
        const w = window as unknown as { __installAnswer: string; __asked: Asked };
        w.__installAnswer = 'yes';
        w.__asked.length = 0;
    });
    const answer = writeNode(page, args);
    await expect.poll(async () => (await asked(page)).map((a) => a.command)).toContain('core_rust_install');
    await tellRust(page, { state: 'installing', fraction: 0.42, confined: true });
    await page.waitForTimeout(300);
    expect((await asked(page)).map((a) => a.command)).not.toContain('core_write_kind');
    await tellRust(page, { state: 'installed', version: '1.95.0', bytes: 712_000_000, confined: true });
    const yes = await answer;
    expect(yes.ok, yes.text).toBe(true);
    expect(yes.text).toMatch(/^Written\./);
    const write = (await asked(page)).filter((a) => a.command === 'core_write_kind');
    expect(write).toEqual([{ command: 'core_write_kind', args: { kind: 'made.lp', ports: `kind made.lp\n${LP_PORTS}\n`, source: LP, language: 'rust' } }]);
    expect(readFileSync(join(dir, 'kinds', 'made.lp', 'kind.rs'), 'utf8')).toBe(LP);
    expect(existsSync(join(dir, 'kinds', 'made.lp', 'kind.sig'))).toBe(false);
    // One node of it, which waits to be allowed: the one pill on it is Allow.
    const allow = page.locator('[data-written="allow"]');
    await expect(allow).toBeVisible({ timeout: 30_000 });
    await expect(allow).toHaveText('Allow');
});

test('Settings: the Rust row follows the app, with one action at a time', async ({ page }, testInfo) => {
    await open(page, testInfo.outputPath('project'), { state: 'absent', confined: false });
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('region', { name: 'Settings' }).getByRole('button', { name: /^App/ }).click();
    const row = page.locator('[data-rust-row]');
    await expect(row).toHaveAttribute('data-rust-row', 'absent');
    await expect(row.locator('[data-rust-state]')).toHaveText('None');
    // Not fenced in on this computer: one warn pill, its words in its hint.
    await expect(row.locator('[data-rust-unfenced]')).toHaveText('Unfenced');
    await expect(row.locator('[title]')).toHaveCount(0);

    // Install: the person's own install (the dialog even after a no), then the pill fills.
    await row.getByRole('button', { name: 'Install' }).click();
    await expect.poll(async () => (await asked(page)).map((a) => a.command)).toContain('core_rust_install_from_settings');
    expect((await asked(page)).map((a) => a.command)).not.toContain('core_rust_install');
    await tellRust(page, { state: 'installing', fraction: 0.42, confined: false });
    await expect(row.getByRole('progressbar', { name: 'Installing Rust' })).toHaveText('42%');
    await expect(row.getByRole('button', { name: 'Install' })).toHaveCount(0);

    // Cancel: back to none.
    await row.getByRole('button', { name: 'Cancel' }).click();
    await expect(row).toHaveAttribute('data-rust-row', 'absent');

    // Installed: its size and Remove, which asks the app.
    await tellRust(page, { state: 'installed', version: '1.95.0', bytes: 712_000_000, confined: false });
    await expect(row.locator('[data-rust-state]')).toHaveText('Installed');
    await expect(row.locator('[data-rust-size]')).toHaveText('712 MB');
    await row.getByRole('button', { name: 'Remove' }).click();
    await expect.poll(async () => (await asked(page)).map((a) => a.command)).toContain('core_rust_remove');
});
