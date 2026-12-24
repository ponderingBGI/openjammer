import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { skipWithoutOj } from '../src/core/__tests__/ojBinary';
import { writeWav } from '../src/core/coreSamples';
import { TauriWebDriver, waitForDriver } from './webdriver';

/**
 * The desktop app and its engine: it serves the last project, or the one `--core PATCH` names, with
 * `oj serve`, the page shows it, a crashed engine is started again and the page
 * follows it to the new door by itself. The engine of an app that is killed plays
 * on, and the app has it again when it is opened again. One that is closed ends it.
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
/** What every start of the app gets: no sound card, and no session bus. A server's bus knows the
 * desktop's portal but cannot start it, and the window then waits 25 seconds for the portal's theme. */
const env = { ...process.env, OPENJAMMER_CORE_DEVICE: 'null', DBUS_SESSION_BUS_ADDRESS: 'disabled:' };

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

/** The app `driver` started, by way of WebKitWebDriver. */
const appsOf = (driver: ReturnType<typeof Bun.spawn>) => childrenOf(driver.pid).flatMap(childrenOf);

/** Close the app as the system does when it ends, and wait for its engine to end with it. */
async function closeApp(driver: ReturnType<typeof Bun.spawn>, engine: number) {
    for (const app of appsOf(driver)) process.kill(app, 'SIGTERM');
    await until('the engine to go', () => (alive(engine) ? undefined : true), 10_000);
}

/**
 * End the session and then tauri-driver. WebKitWebDriver ends the app only after it has
 * answered the delete, and tauri-driver kills WebKitWebDriver outright: killed before
 * the app is gone, it leaves the app running, orphaned, with its engine.
 */
async function endDriver(browser: TauriWebDriver, driver: ReturnType<typeof Bun.spawn> | null) {
    const apps = driver ? appsOf(driver) : [];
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

// Under OJ_REQUIRED=1 (CI's "Desktop app" job), an enabled run without a
// built `oj` fails instead of skipping.
describe.skipIf(!enabled || process.platform !== 'linux' || skipWithoutOj())('the desktop app on the new core', () => {
    test('serves the patch, survives an engine crash, and has the engine again after a crash of its own', async () => {
        expect(existsSync(binary)).toBe(true);
        dir = await mkdtemp(join(tmpdir(), 'openjammer-core-mode-'));
        const patch = join(dir, 'wobble.oj');
        copyFileSync(resolve(root, 'core/examples/wobble.oj'), patch);
        driver = Bun.spawn(['tauri-driver'], {
            cwd: root,
            env: {
                ...env,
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

        // The app is killed outright: the engine plays on, and the next app has it at once.
        const app = parentOf(second.pid!);
        process.kill(app, 'SIGKILL');
        await until('the app to go', () => (alive(app) ? undefined : true), 10_000);
        await browser.quit();
        expect(alive(second.pid!)).toBe(true);
        await browser.start(binary, undefined, ['--core', patch]);
        await browser.waitFor('css selector', '[data-canvas-node-root="lp"]', 120_000);
        const third = await browser.invoke<Status>('core_engine_status');
        expect(third).toMatchObject({ state: 'running', pid: second.pid!, door: second.door! });
        await closeApp(driver, second.pid!);
        await browser.quit();
    }, 240_000);

    test('takes nothing out of the project when the engine crashes, and has its loops again', async () => {
        const home = join(dir, 'set');
        const patch = join(home, 'set.oj');
        await mkdir(`${patch}.blobs`, { recursive: true });
        /** A tone of so many seconds in the project's own sounds, and how an input names it. */
        const sound = async (name: string, hz: number, seconds: number) => {
            const wav = writeWav([Float32Array.from({ length: seconds * 48_000 }, (_, i) => 0.2 * Math.sin((2 * Math.PI * hz * i) / 48_000))], 48_000);
            const hash = createHash('sha256').update(wav).digest('hex');
            await writeFile(join(`${patch}.blobs`, hash), wav);
            return `blob:${hash}:${name}.wav`;
        };
        // Layers long enough for the page to be back before a fresh engine has read them.
        await writeFile(patch, [
            'node time ctl.transport bpm=120 autoplay=1',
            `node loop audio.looper layer1=${await sound('one', 220, 20)} layer3=${await sound('three', 330, 20)} waits=1`,
            `node a audio.player song=${await sound('a', 110, 30)}`,
            `node b audio.player song=${await sound('b', 165, 30)}`,
            'node decks audio.decks first=2',
            'node out audio.out',
            'wire a.audio -> decks.in1',
            'wire b.audio -> decks.in2',
            'wire decks.audio -> loop.audio',
            'wire loop.audio -> out.audio',
            '',
        ].join('\n'));
        await browser.start(binary, undefined, ['--core', patch]);
        await browser.waitFor('css selector', '[data-canvas-node-root="loop"]', 120_000);
        /** What the page has heard from the engine behind `door`: the loop goes round with both its layers. */
        const loops = (door: string) => until('the loop', async () => {
            const heard = () => browser.execute<{ url: string; status: string; kept?: string; state?: string; position?: string }>(
                'const { url, status, values } = window.__ojCore.session; const [kept, state, position] = ["kept", "state", "position"].map((port) => values.get(`loop.${port}`)); return { url, status, kept, state, position }',
            );
            const before = await heard();
            if (before.url !== door || before.status !== 'live') return undefined;
            await Bun.sleep(300);
            const now = await heard();
            return now.url === door && now.kept === '5' && now.state === '3' && now.position !== before.position ? true : undefined;
        }, 30_000);
        let engine = await browser.invoke<Status>('core_engine_status');
        await loops(engine.door!.url);
        const written = readFileSync(patch, 'utf8');
        expect(written).toContain('layer1=');
        // Twice: the second crash is one of an engine that had not run for long.
        for (const _ of [1, 2]) {
            await Bun.sleep(6000);
            const last = engine.pid!;
            process.kill(last, 'SIGKILL');
            const crashed = Date.now();
            engine = await until('a new engine', async () => {
                const now = await browser.invoke<Status>('core_engine_status');
                return now.state === 'running' && now.pid !== last ? now : undefined;
            });
            console.log(`a new engine after ${Date.now() - crashed} ms`);
            await loops(engine.door!.url);
            expect(readFileSync(patch, 'utf8')).toBe(written);
        }
        await closeApp(driver!, engine.pid!);
        await browser.quit();
        expect(readFileSync(patch, 'utf8')).toBe(written);
    }, 240_000);

    test('opens on the default project, made for a first run; closing the app ends its engine', async () => {
        const home = await mkdtemp(join(tmpdir(), 'openjammer-core-default-'));
        // A desktop names its Documents folder in user-dirs.dirs. Without that file the system's
        // documents folder is the home folder itself, and the project is made at ~/OpenJammer.
        await mkdir(join(home, 'config'), { recursive: true });
        await mkdir(join(home, 'Documents'), { recursive: true });
        await writeFile(join(home, 'config', 'user-dirs.dirs'), 'XDG_DOCUMENTS_DIR="$HOME/Documents"\n');
        await endDriver(browser, driver);
        driver = Bun.spawn(['tauri-driver'], {
            cwd: root,
            env: {
                ...env,
                // A new person: their own home, so Documents is theirs.
                HOME: home,
                // The compiler that builds the shipped kinds stays this computer's own: rustup
                // looks for it in the home folder unless told.
                RUSTUP_HOME: process.env.RUSTUP_HOME ?? join(homedir(), '.rustup'),
                XDG_DATA_HOME: join(home, 'data'),
                XDG_CONFIG_HOME: join(home, 'config'),
            },
            stdout: 'inherit', stderr: 'inherit',
        });
        try {
            await waitForDriver();
            await browser.start(binary, undefined, []);
            const served = await until('the engine', async () => {
                const now = await browser.invoke<Status>('core_engine_status');
                return now.state === 'running' ? now : undefined;
            }, 180_000);
            expect(served.patch).toBe(join(home, 'Documents', 'OpenJammer', 'Untitled', 'Untitled.oj'));
            expect(await browser.execute<string>('return location.href')).toContain('core=1&desktop=1');
            await closeApp(driver, served.pid!);
            await endDriver(browser, driver);
            driver = null;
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
