import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { OJ } from '../src/core/__tests__/ojBinary';
import { expect, test } from './helpers/coreTest';

/** The sounds of a plugin, one after another: with the arrows on its card, and by name. */

const HOST = OJ && join(dirname(OJ), 'oj-plughost');
const PLUGINS = OJ && join(dirname(OJ), 'liboj_plugtest.so');
test.skip(!HOST || !PLUGINS || !existsSync(HOST) || !existsSync(PLUGINS), 'no engine with test plugins: `cd core && cargo build --release -p oj -p oj-plughost -p oj-plugtest`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(async () => {
    // It writes in there until it has ended.
    if (engine?.kill()) await once(engine, 'exit');
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('the arrows on its card go from one to the next', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-sounds-'));
    const homes = join(dir, 'homes');
    for (const folder of ['clap', 'home', 'homes/oj-test/sounds/Basses']) mkdirSync(join(dir, folder), { recursive: true });
    copyFileSync(PLUGINS!, join(dir, 'clap/oj-test.clap'));
    writeFileSync(join(homes, 'oj-test/sounds/Basses/Deep "one".sound'), '');
    const patch = join(dir, 'set.oj');
    writeFileSync(patch, 'node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n');
    const tell = (words: string) => execFileSync(OJ!, ['tell', patch, words], { encoding: 'utf8' });
    const door = () => (existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], {
        cwd: dir,
        stdio: 'ignore',
        env: { ...process.env, HOME: join(dir, 'home'), OJ_PLUGIN_HOMES: homes, OJ_PLUGINS: join(dir, 'index'), OJ_CLAP_DIRS: join(dir, 'clap'), OJ_PLUGHOST: HOST!, OJ_ADDONS: join(dir, 'addons') },
    });
    await expect.poll(() => door().includes(' '), { timeout: 60_000 }).toBe(true);
    tell('addon add clap');
    const [url, word] = door().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    await expect(page.locator('[data-canvas-node-root="osc"]')).toBeVisible({ timeout: 30_000 });

    /** Its sounds are read a moment after the plugin is found: what is meant stands first then. */
    const say = async (words: string, first: string) => {
        await page.keyboard.press('Control+k');
        await page.keyboard.type(words);
        await expect(page.getByRole('option').first()).toContainText(first, { timeout: 15_000 });
        await page.keyboard.press('Enter');
    };
    await say('warm pad', 'Warm Pad');
    const card = page.locator('[data-canvas-node-root="preset"]');
    await expect(card).toContainText('Warm Pad', { timeout: 30_000 });
    await card.locator('.oj-node__header').click();
    await card.getByRole('button', { name: /next sound/ }).click();
    await expect(card).toContainText('Deep "one"');
    await page.screenshot({ path: testInfo.outputPath('sounds.png') });
    await card.getByRole('button', { name: /previous sound/ }).click();
    await expect(card).toContainText('Warm Pad');
    await say('next preset', 'Next sound');
    await expect(card).toContainText('Deep "one"');
});
