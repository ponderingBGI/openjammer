import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * Keyboard modes 1 to 9 on a served patch (`src/core/keysModes.ts`): two
 * `keys.in` nodes, one numbered 2 in its place and one numbered by the page.
 * None is on at first and a letter plays nothing; `2` puts the keys of the computer on the first and `3`
 * (after `1`) on the second, and a second client of the engine hears the same
 * key arrive as a note of each in turn.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build --release -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test('the number keys choose which keyboard the keys of the computer play', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-modes-'));
    const patch = join(dir, 'keys.oj');
    writeFileSync(
        patch,
        'node bass keys.in\nnode lead keys.in\nnode low audio.poly level=0.4\nnode high audio.poly level=0.4\nnode mix audio.mix\nnode out audio.out\n' +
            'wire bass.notes -> low.notes\nwire lead.notes -> high.notes\nwire low.audio -> mix.a\nwire high.audio -> mix.b\nwire mix.audio -> out.audio\n',
    );
    // `bass` keeps 2; `lead` keeps no number, so the page gives it 3.
    writeFileSync(
        `${patch}.layout`,
        'node bass place x=0 y=0 key=2\nnode lead place x=0 y=560\nnode low place x=420 y=0\nnode high place x=420 y=560\nnode mix place x=900 y=280\nnode out place x=1160 y=280\n',
    );
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore' });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];

    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const bass = page.locator('[data-canvas-node-root="bass"]');
    const lead = page.locator('[data-canvas-node-root="lead"]');
    await expect(bass.locator('[data-core-keys-on]')).toHaveText('2', { timeout: 30_000 });
    await expect(lead.locator('[data-core-keys-on]')).toHaveText('3');

    // A second client of the engine: it hears the notes this page plays.
    await page.evaluate(([door, secret]) => {
        const w = window as unknown as { __played: string[]; __ear: WebSocket; __greeted: boolean };
        w.__played = [];
        w.__greeted = false;
        w.__ear = new WebSocket(door);
        w.__ear.onopen = () => w.__ear.send(`hello oj 1 ${secret}`);
        w.__ear.onmessage = (event) => {
            const line = String(event.data);
            if (line.trim() === 'ok oj 1') w.__greeted = true;
            // When it was played is another matter (`core/oj/tests/notes.rs`).
            if (line.startsWith('played ')) w.__played.push(line.replace(/ heard=\d+$/, ''));
        };
    }, [url, word] as const);
    const heard = () => page.evaluate(() => (window as unknown as { __played: string[] }).__played);
    // Greeted, not only open: the engine tells what is played to greeted clients only.
    await expect.poll(() => page.evaluate(() => (window as unknown as { __greeted: boolean }).__greeted)).toBe(true);

    // None is on: a letter is no note, with a keyboard chosen neither. 2 is bass's mode.
    await page.keyboard.press('z');
    await bass.locator('.oj-node__header').click();
    await page.keyboard.press('z');
    await page.keyboard.press('2');
    await expect(bass.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'true');
    await expect(lead.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.down('z');
    await expect.poll(heard).toEqual([expect.stringMatching(/^played bass on 48 /)]);
    await page.keyboard.up('z');
    await page.screenshot({ path: testInfo.outputPath('mode-2.png') });

    // 1 lets go, 3 is lead's: the same key is now a note of the other keyboard.
    await page.keyboard.press('1');
    await page.keyboard.press('3');
    await expect(lead.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'true');
    await expect(bass.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.down('z');
    await page.keyboard.up('z');
    // Shift and 2, with the hands on the notes: bass at once.
    await page.keyboard.press('Shift+Digit2');
    await expect(bass.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.down('x');
    await page.keyboard.up('x');
    await page.screenshot({ path: testInfo.outputPath('mode-3.png') });

    await expect.poll(heard).toEqual([
        expect.stringMatching(/^played bass on 48 /),
        'played bass off 48',
        expect.stringMatching(/^played lead on 48 /),
        'played lead off 48',
        expect.stringMatching(/^played bass on 50 /),
        'played bass off 50',
    ]);
    // Esc goes back to mode 1.
    await page.keyboard.press('Escape');
    await expect(bass.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'false');
});
