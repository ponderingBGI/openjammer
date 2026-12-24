import { spawn, type ChildProcess } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * Ableton Link from the tempo in the pill, on a served patch whose engine has
 * a stand-in for `oj-link` that is always in a session with one other, at
 * 125.5 BPM. A press on the tempo opens it, the pill grows without moving Play,
 * and the number is the session's from then on, after a reload too.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

const STAND_IN = `#!/bin/sh
while read -r word n _; do
  [ "$word" = clock ] && echo "session clock=$n now=0 peers=1 bpm=125.5 beat=0 playing=0 since=0"
done
exit 0
`;

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('a press on the tempo opens it, and Ableton Link makes it the tempo of everyone', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-link-'));
    const patch = join(dir, 'link.oj');
    writeFileSync(patch, 'node clock ctl.transport autoplay=0\nnode click audio.click\nnode out audio.out\nwire click.audio -> out.audio\n');
    const link = join(dir, 'oj-link');
    writeFileSync(link, STAND_IN);
    chmodSync(link, 0o755);
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore', env: { ...process.env, OJ_LINK: link } });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];
    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);

    const play = page.locator('.oj-transport__play');
    const tempo = page.getByRole('button', { name: 'Tempo 120 BPM' });
    await expect(tempo).toBeVisible({ timeout: 30_000 });
    const name = page.getByRole('button', { name: 'Ableton Link' });
    // It is there, in a fold with no width.
    await expect(name).not.toBeInViewport();
    const at = (await play.boundingBox())!.x;
    await tempo.click();
    await expect(name).toBeVisible();
    await expect(name).toBeInViewport({ ratio: 1 });
    // Nothing moves under the hand.
    await expect.poll(async () => Math.abs((await play.boundingBox())!.x - at)).toBeLessThan(1);
    await page.screenshot({ path: testInfo.outputPath('open.png') });

    await name.click();
    const shared = page.getByRole('button', { name: 'Tempo 125.5 BPM' });
    await expect(shared).toBeVisible();
    await expect(shared).toHaveClass(/is-in-time/);
    await page.reload();
    await expect(shared).toBeVisible({ timeout: 30_000 });

    await shared.click();
    await name.click();
    await expect(page.locator('.oj-transport__tempo')).not.toHaveClass(/is-in-time/);
});
