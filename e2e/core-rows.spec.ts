import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';

/**
 * A keyboard's rows and pedal on a served patch (`keys.in`'s `row1` to
 * `row3`, `oj/host/keys.in/README.md`): `split` has row 1 on a lead and row
 * 3 on a bass, `plain` has no row wired. The card of `plain` shows no Row
 * socket until a wire from an input is in hand; that of `split` shows the
 * two wired ones and draws its keys as the three rows. In mode 2 `Q`, `A`
 * and `Z` are a note of each row, each said with its row, and each
 * instrument lists only its row's key; Space is the pedal, on `sustain`.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

// Tall enough to show every card whole in the pictures.
test.use({ viewport: { width: 1600, height: 1500 } });

test('a keyboard plays each row on an output of its own, only the rows chosen, and Space is its pedal', async ({ page }, testInfo) => {
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-rows-'));
    const patch = join(dir, 'rows.oj');
    writeFileSync(
        patch,
        'node split keys.in\nnode plain keys.in\nnode lead audio.poly level=0.4\nnode bass audio.poly level=0.4\nnode free audio.poly level=0.4\n' +
            'node mix audio.mix\nnode out audio.out\n' +
            'wire split.row1 -> lead.notes\nwire split.row3 -> bass.notes\nwire split.sustain -> lead.sustain\n' +
            'wire lead.audio -> mix.a\nwire bass.audio -> mix.b\nwire mix.audio -> out.audio\n',
    );
    writeFileSync(
        `${patch}.layout`,
        'node split place x=0 y=0 key=2\nnode plain place x=0 y=700 key=3\nnode lead place x=420 y=0\nnode bass place x=420 y=440\nnode free place x=420 y=880\n' +
            'node mix place x=980 y=300\nnode out place x=1220 y=300\n',
    );
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore' });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];

    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const split = page.locator('[data-canvas-node-root="split"]');
    const plain = page.locator('[data-canvas-node-root="plain"]');
    const lead = page.locator('[data-canvas-node-root="lead"]');
    const bass = page.locator('[data-canvas-node-root="bass"]');
    await expect(split.locator('[data-core-keys-on]')).toHaveText('2', { timeout: 30_000 });
    const socket = (card: typeof split, port: string) => card.locator(`[data-port-id="${port}"]`);

    // The rows show where they are wired, and nowhere else at rest.
    await expect(socket(split, 'row1')).toBeVisible();
    await expect(socket(split, 'row3')).toBeVisible();
    await expect(socket(split, 'row2')).toHaveCount(0);
    for (const row of ['row1', 'row2', 'row3']) await expect(socket(plain, row)).toHaveCount(0);
    // With a row wired the keys are the three rows and Space; without, the piano.
    await expect(split.locator('[data-core-row]')).toHaveCount(3);
    await expect(split.locator('[data-core-pedal]')).toBeVisible();
    await expect(plain.locator('[data-core-row]')).toHaveCount(0);
    await expect(plain.getByRole('group', { name: 'plain piano' })).toBeVisible();

    // A notice of the engine's (an oj built without MIDI devices says so) goes before the pictures are taken.
    await expect(page.getByText(/built without MIDI devices/)).toBeHidden({ timeout: 30_000 });
    await page.screenshot({ path: testInfo.outputPath('rows-canvas.png') });

    // A wire from an input in hand, brought near: the rows of plain open for it, and close when it is dropped.
    const plainHeight = (await plain.boundingBox())!.height;
    await page.locator('[data-canvas-node-root="free"] [data-port-id="notes"]').first().click();
    await plain.locator('.oj-node__header').hover();
    for (const row of ['row1', 'row2', 'row3']) await expect(socket(plain, row)).toBeVisible();
    await plain.screenshot({ path: testInfo.outputPath('rows-drag.png') });
    await page.keyboard.press('Escape');
    await expect(socket(plain, 'row1')).toHaveCount(0);
    // The card is as short as before (within a pixel, as it is drawn at the zoom).
    await expect.poll(async () => Math.abs((await plain.boundingBox())!.height - plainHeight)).toBeLessThan(1);

    // A second client of the engine: it hears what is played, and the pedal.
    await page.evaluate(([door, secret]) => {
        const w = window as unknown as { __played: string[]; __sustain: string[]; __ear: WebSocket; __greeted: boolean };
        w.__played = [];
        w.__sustain = [];
        w.__greeted = false;
        w.__ear = new WebSocket(door);
        w.__ear.onopen = () => w.__ear.send(`hello oj 1 ${secret}`);
        w.__ear.onmessage = (event) => {
            const line = String(event.data);
            if (line.trim() === 'ok oj 1') {
                w.__greeted = true;
                w.__ear.send('watch split.sustain');
            }
            // When it was played is another matter (`core/oj/tests/notes.rs`).
            if (line.startsWith('played ')) w.__played.push(line.replace(/ heard=\d+$/, ''));
            if (line.startsWith('value split.sustain ')) w.__sustain.push(line.slice('value split.sustain '.length));
        };
    }, [url, word] as const);
    const heard = () => page.evaluate(() => (window as unknown as { __played: string[] }).__played);
    const sustain = () => page.evaluate(() => (window as unknown as { __sustain: string[] }).__sustain.at(-1));
    await expect.poll(() => page.evaluate(() => (window as unknown as { __greeted: boolean }).__greeted)).toBe(true);
    await expect.poll(sustain).toBe('0');

    // 2: Q and Z are a key of each row that is wired; A is no note.
    await page.keyboard.press('2');
    await expect(split.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.down('q');
    await page.keyboard.down('a');
    await page.keyboard.down('z');
    await page.keyboard.down('Space');
    await expect(split.locator('[data-core-key="72"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(split.locator('[data-core-pedal]')).toHaveAttribute('aria-pressed', 'true');
    // Each instrument lists the key of its own row only: one C, not the two held.
    await expect(lead.getByLabel('lead sounds')).toHaveText('C');
    await expect(bass.getByLabel('bass sounds')).toHaveText('C');
    await expect.poll(sustain).toBe('1');
    await split.screenshot({ path: testInfo.outputPath('rows-card.png') });
    await lead.screenshot({ path: testInfo.outputPath('rows-lead.png') });
    await page.keyboard.up('Space');
    await page.keyboard.up('q');
    await page.keyboard.up('a');
    await page.keyboard.up('z');
    await expect.poll(sustain).toBe('0');
    await expect.poll(heard).toEqual([
        expect.stringMatching(/^played split on 72 \S+ row=1$/),
        expect.stringMatching(/^played split on 48 \S+ row=3$/),
        'played split cc 64 1',
        'played split cc 64 0',
        'played split off 72 row=1',
        'played split off 48 row=3',
    ]);

    // Mode 3 plays plain, which has no row wired: the tracker layout, notes with no row.
    await page.keyboard.press('3');
    await expect(plain.locator('[data-core-keys-on]')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.down('q');
    await page.keyboard.up('q');
    await expect.poll(async () => (await heard()).slice(6)).toEqual([expect.stringMatching(/^played plain on 60 \S+$/), 'played plain off 60']);

    // Rows are chosen on the card, with no wire of their own: from then on they alone sound, and the others are faint.
    await openCard(page, 'plain');
    await plain.locator('[data-core-row-choice="3"]').click();
    await plain.locator('[data-core-row-choice="1"]').click();
    await expect(plain.locator('[data-core-row="2"]')).toHaveClass(/is-off/);
    await expect(plain.locator('[data-core-row="1"]')).not.toHaveClass(/is-off/);
    await expect.poll(() => readFileSync(`${patch}.layout`, 'utf8')).toContain('set plain.rows 13');
    await plain.screenshot({ path: testInfo.outputPath('rows-chosen.png') });
    for (const letter of ['a', 'z']) await page.keyboard.press(letter);
    await expect.poll(async () => (await heard()).slice(8)).toEqual([expect.stringMatching(/^played plain on 48 \S+ row=3$/), 'played plain off 48 row=3']);
    // None left chosen: the piano again.
    await plain.locator('[data-core-row-choice="3"]').click();
    await plain.locator('[data-core-row-choice="1"]').click();
    await expect(plain.getByRole('group', { name: 'plain piano' })).toBeVisible();
    await page.keyboard.press('Escape');
});
