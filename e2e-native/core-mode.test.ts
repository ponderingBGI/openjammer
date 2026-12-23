import { afterAll, describe, expect, test } from 'bun:test';
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { skipWithoutOj } from '../src/core/__tests__/ojBinary';
import { TauriWebDriver, waitForDriver } from './webdriver';

/**
 * The desktop app on the new core (its default, or `--core PATCH`): it serves the patch with
 * `oj serve`, the page shows it, a crashed engine is started again and the page
 * follows it to the new door by itself, and a killed app leaves no engine behind.
 *
 *   (cd core && cargo build -p oj -p oj-plughost)
 *   bun run build && cargo build -p oj-tauri --features custom-protocol
 *   OJ_NATIVE_E2E_RUN=1 xvfb-run -a bun test e2e-native/core-mode.test.ts
 *
 * The engine plays on the null device (`OPENJAMMER_CORE_DEVICE=null`), so no
 * sound card is needed.
 */

const enabled = process.env.OJ_NATIVE_E2E_RUN === '1';
const root = resolve(import.meta.dir, '..');
const binary = process.env.OJ_NATIVE_APP ?? resolve(root, 'target', 'debug', process.platform === 'win32' ? 'openjammer.exe' : 'openjammer');

type Status = { state: string; pid?: number; patch: string; door?: { url: string; word: string } };

/** Whether a process is alive (a zombie is not). Linux only. */
function alive(pid: number): boolean {
    try {
        const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
        return !stat.slice(stat.lastIndexOf(')') + 1).trim().startsWith('Z');
    } catch {
        return false;
    }
}

function parentOf(pid: number): number {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return Number(stat.slice(stat.lastIndexOf(')') + 1).trim().split(/\s+/)[1]);
}

/** The processes `pid` started that still run. Linux only. */
function childrenOf(pid: number): number[] {
    const children: number[] = [];
    for (const entry of readdirSync('/proc')) {
        const child = Number(entry);
        if (!Number.isInteger(child)) continue;
        try {
            if (parentOf(child) === pid && alive(child)) children.push(child);
        } catch { /* it ended while being read */ }
    }
    return children;
}

/**
 * End the session and then tauri-driver. WebKitWebDriver ends the app only after it has
 * answered the delete, and tauri-driver kills WebKitWebDriver outright: killed before
 * the app is gone, it leaves the app running, orphaned, with its engine.
 */
async function endDriver(browser: TauriWebDriver, driver: ReturnType<typeof Bun.spawn> | null) {
    const apps = driver ? childrenOf(driver.pid).flatMap(childrenOf) : [];
    try {
        await browser.quit();
        await until('the app to close with its session', () => (apps.some(alive) ? undefined : true), 10_000);
    } finally {
        // Also when the app did not close: the driver never outlives the test.
        if (driver) {
            driver.kill();
            await driver.exited;
        }
    }
}

async function until<T>(what: string, read: () => Promise<T | undefined> | T | undefined, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = await read();
        if (value !== undefined) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await Bun.sleep(100);
    }
}

let dir = '';
let driver: ReturnType<typeof Bun.spawn> | null = null;
const browser = new TauriWebDriver();

afterAll(async () => {
    try {
        await endDriver(browser, driver);
    } finally {
        if (dir) await rm(dir, { recursive: true, force: true });
    }
});

// Under OJ_REQUIRED=1 (CI's "App on the core" job), an enabled run without a
// built `oj` fails instead of skipping.
describe.skipIf(!enabled || process.platform !== 'linux' || skipWithoutOj())('the desktop app on the new core', () => {
    test('serves the patch, survives an engine crash, and takes the engine with it when killed', async () => {
        expect(existsSync(binary)).toBe(true);
        dir = await mkdtemp(join(tmpdir(), 'openjammer-core-mode-'));
        const patch = join(dir, 'wobble.oj');
        copyFileSync(resolve(root, 'core/examples/wobble.oj'), patch);
        driver = Bun.spawn(['tauri-driver'], {
            cwd: root,
            env: {
                ...process.env,
                OJ_DEV_SKIP_PI: '1',
                OPENJAMMER_CORE_DEVICE: 'null',
                XDG_DATA_HOME: join(dir, 'data'),
                XDG_CONFIG_HOME: join(dir, 'config'),
            },
            stdout: 'inherit', stderr: 'inherit',
        });
        await waitForDriver();
        await browser.start(binary, undefined, ['--core', patch]);

        // The patch is on the canvas, served by the app's engine.
        await browser.waitFor('css selector', '[data-canvas-node-root="osc"]', 120_000);
        const first = await browser.invoke<Status>('core_engine_status');
        expect(first.state).toBe('running');
        expect(first.patch).toBe(patch);
        const pid = first.pid!;
        expect(alive(pid)).toBe(true);
        // The word never reaches the page's address.
        const href = await browser.execute<string>('return location.href');
        expect(href).toContain('core=1&desktop=1');
        expect(href).not.toContain(first.door!.word);

        // The engine crashes: the app starts it again and the page follows.
        process.kill(pid, 'SIGKILL');
        const second = await until('a new engine', async () => {
            const now = await browser.invoke<Status>('core_engine_status');
            return now.state === 'running' && now.pid !== pid ? now : undefined;
        });
        expect(second.door!.word).not.toBe(first.door!.word);
        await until('the page on the new door', async () => {
            const at = await browser.execute<{ url: string; status: string } | null>(
                'const c = window.__ojCore; return c ? { url: c.session.url, status: c.session.status } : null',
            );
            return at && at.url === second.door!.url && at.status === 'live' ? true : undefined;
        });
        await until('no banner', async () => {
            const banners = await browser.execute<number>('return document.querySelectorAll(\'[aria-label="Engine connection"]\').length');
            return banners === 0 ? true : undefined;
        });
        await browser.waitFor('css selector', '[data-canvas-node-root="lp"]');

        // The app is killed outright: the kernel takes the engine with it.
        const app = parentOf(second.pid!);
        process.kill(app, 'SIGKILL');
        await until('the engine to go', () => (alive(second.pid!) ? undefined : true), 10_000);
        await browser.quit();
    }, 240_000);

    test('opens on the core by default, on the default project; OPENJAMMER_CORE=0 starts no engine, and the page says so', async () => {
        const home = await mkdtemp(join(tmpdir(), 'openjammer-core-default-'));
        // A desktop names its Documents folder in user-dirs.dirs. Without that file the system's
        // documents folder is the home folder itself, and the project is made at ~/OpenJammer.
        await mkdir(join(home, 'config'), { recursive: true });
        await mkdir(join(home, 'Documents'), { recursive: true });
        await writeFile(join(home, 'config', 'user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n');
        // The runner's own choice of engine is not the default this test is about.
        const { OPENJAMMER_CORE: _runnerChoice, ...base } = process.env;
        const launch = async (env: Record<string, string>, args: string[] = []) => {
            await endDriver(browser, driver);
            driver = Bun.spawn(['tauri-driver'], {
                cwd: root,
                env: {
                    ...base,
                    OJ_DEV_SKIP_PI: '1',
                    OPENJAMMER_CORE_DEVICE: 'null',
                    // A new person: their own home, so Documents is theirs.
                    HOME: home,
                    XDG_DATA_HOME: join(home, 'data'),
                    XDG_CONFIG_HOME: join(home, 'config'),
                    ...env,
                },
                stdout: 'inherit', stderr: 'inherit',
            });
            await waitForDriver();
            await browser.start(binary, undefined, args);
        };
        try {
            // No flag, no environment: the core, serving the default project, made for a first run.
            await launch({});
            const served = await until('the engine', async () => {
                const now = await browser.invoke<Status>('core_engine_status');
                return now.state === 'running' ? now : undefined;
            }, 180_000);
            expect(served.patch).toBe(join(home, 'Documents', 'OpenJammer', 'Untitled', 'Untitled.oj'));
            expect(await browser.execute<string>('return location.href')).toContain('core=1&desktop=1');
            const pid = served.pid!;
            // No way back: the app builds the old backend, which no page reaches any more, and
            // no engine of the core. The page follows the app's engine and says it was not started.
            const saysNoEngine = async () => ((await browser.execute<string>('return document.body.innerText')).includes('started without its engine') ? true : undefined);
            await launch({ OPENJAMMER_CORE: '0' });
            await until('the page to say the app started no engine', saysNoEngine);
            expect(await browser.execute<string>('return location.href')).not.toContain('core=');
            await expect(browser.invoke<Status>('core_engine_status')).rejects.toThrow();
            await until('the first engine to go', () => (alive(pid) ? undefined : true), 10_000);
            // `--no-core` says the same.
            await launch({}, ['--no-core']);
            await until('the page to say the app started no engine', saysNoEngine);
            await expect(browser.invoke<Status>('core_engine_status')).rejects.toThrow();
        } finally {
            await browser.quit();
            await rm(home, { recursive: true, force: true });
        }
    }, 360_000);
});

// Needs no app: a stand-in driver whose "app" (its child's child) never closes.
describe.skipIf(process.platform !== 'linux')('ending the driver', () => {
    test('kills and reaps the driver even when the app does not close', async () => {
        const stand = Bun.spawn(['sh', '-c', 'sh -c "sleep 60 & wait" & wait'], { stdout: 'ignore', stderr: 'ignore' });
        const apps = await until('the stand-in app', () => {
            const found = childrenOf(stand.pid).flatMap(childrenOf);
            return found.length ? found : undefined;
        }, 5_000);
        try {
            const ended = await endDriver(new TauriWebDriver(), stand).then(() => 'closed', (e: Error) => e.message);
            expect(ended).toBe('timed out waiting for the app to close with its session');
            expect(alive(stand.pid)).toBe(false);
            expect(stand.exitCode ?? stand.signalCode).not.toBeNull();
        } finally {
            stand.kill();
            for (const app of apps) {
                try { process.kill(app, 'SIGKILL'); } catch { /* gone */ }
            }
        }
    }, 30_000);
});
