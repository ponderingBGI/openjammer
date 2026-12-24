import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { openCard } from './helpers/openCard';
import { showCanvas } from './journeys/coreSupport';
import { OJ, skipWithoutOj } from '../src/core/__tests__/ojBinary';
import { docFromLines } from '../src/core/protocol';

/**
 * Bundled cables on a served patch (`docs/bundled-cables.md`). A keyboard's
 * rows go from its bundle handle onto three instruments, one row each; the
 * three rows of another keyboard into a group are one cable with a count,
 * which fans out when pointed at, is chosen and deleted whole, undone and
 * redone whole, one of its wires picked and deleted alone, moved to another
 * node of the group by dragging it, and wired again from the handle. An old
 * project whose keyboard rows went into a container is imported and shows
 * them as one cable too.
 */

test.skip(skipWithoutOj(), 'no oj binary: build it with `cd core && cargo build -p oj`');

let dir = '';
let engine: ChildProcess | null = null;

test.afterAll(() => {
    engine?.kill();
    if (dir) rmSync(dir, { recursive: true, force: true });
});

test.use({ viewport: { width: 1600, height: 1300 }, deviceScaleFactor: 2 });

/** A cable that was just plugged in swings for a moment. */
async function hangsStill(cable: Locator) {
    let last = '';
    await expect.poll(async () => {
        const before = last;
        last = JSON.stringify(await cable.boundingBox());
        return last === before;
    }).toBe(true);
}

/** Press at the middle of one thing, move there in steps, and let go at the middle of another (or a point). */
async function drag(page: Page, from: Locator, to: Locator | { x: number; y: number }, beforeRelease?: () => Promise<void>) {
    const a = (await from.boundingBox())!;
    const b = 'x' in to ? { x: to.x, y: to.y, width: 0, height: 0 } : (await to.boundingBox())!;
    await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
    await page.mouse.down();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
    await beforeRelease?.();
    await page.mouse.up();
}

test('a keyboard\'s rows are one cable: wired, fanned, deleted, undone, moved and imported as one', async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    dir = mkdtempSync(join(tmpdir(), 'oj-e2e-cables-'));
    const patch = join(dir, 'cables.oj');
    writeFileSync(
        patch,
        'node keys keys.in\nnode lead audio.voice\nnode mid audio.voice\nnode low audio.voice\n' +
            'node rows keys.in\nnode v1 audio.voice\nnode v2 audio.voice\nnode v3 audio.voice\n' +
            'node mix audio.mix\nwire rows.row1 -> v1.notes\nwire rows.row2 -> v2.notes\nwire rows.row3 -> v3.notes\n',
    );
    writeFileSync(
        `${patch}.layout`,
        'node keys place x=0 y=0 key=2\nnode lead place x=470 y=0\nnode mid place x=830 y=0\nnode low place x=1190 y=0\n' +
            'node rows place x=0 y=680 key=3\nnode v1 place x=600 y=680\nnode v2 place x=600 y=880\nnode v3 place x=600 y=1080\n' +
            'node mix place x=1190 y=1150\n',
    );
    const doorFile = `${patch}.ws`;
    const readDoor = () => (existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '');
    engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore' });
    await expect.poll(() => readDoor().includes(' '), { timeout: 60_000 }).toBe(true);
    const [url, word] = readDoor().split(/\s+/) as [string, string];
    /** The wires into a node, as the engine wrote the file. */
    const into = (node: string) =>
        [...docFromLines(readFileSync(patch, 'utf8').split('\n')).wires].filter(([to]) => to.startsWith(`${node}.`)).map(([to, from]) => `wire ${from} -> ${to}`).sort();

    await page.goto(`/?core=1&engine=${url.replace(/^ws:\/\//, '')}#${word}`);
    const card = (id: string) => page.locator(`[data-canvas-node-root="${id}"] > *`).first();
    const handle = (id: string) => page.locator(`[data-bundle-handle="${id}"]`);
    await expect(card('keys')).toBeVisible({ timeout: 30_000 });
    await showCanvas(page);
    await openCard(page, 'keys');
    await expect(handle('keys')).toBeVisible();
    await expect(page.getByText(/built without MIDI devices/)).toBeHidden({ timeout: 30_000 });

    // Another page makes the three voices a group, and adds a second node of it: the rows now cross its edge.
    await page.evaluate(([door, secret]) => {
        const w = window as unknown as { __other: WebSocket; __said: string[] };
        w.__said = [];
        w.__other = new WebSocket(door);
        w.__other.onopen = () => w.__other.send(`hello oj 1 ${secret}`);
        w.__other.onmessage = (event) => {
            const line = String(event.data).trim();
            w.__said.push(line);
            if (line === 'ok oj 1') {
                for (const ask of ['group group.1 g v1 v2 v3', 'layout set g.x 600', 'layout set g.y 760', 'node h group.1', 'layout node h place x=1100 y=760']) w.__other.send(ask);
            }
        };
    }, [url, word] as const);
    await expect(card('h')).toBeVisible({ timeout: 30_000 });
    await expect(card('g')).toBeVisible();

    // 1. The handle on three instruments, one after another: each takes its own row.
    // The card grows a socket for each row wired, and its handle moves down with it: each drop waits for its row.
    for (const [at, target] of ['lead', 'mid', 'low'].entries()) {
        await drag(page, handle('keys'), card(target));
        await expect.poll(() => into(target)).toEqual([`wire keys.row${at + 1} -> ${target}.notes`]);
        await expect(page.locator(`[data-canvas-node-root="keys"] [data-port-id="row${at + 1}"]`)).toBeVisible();
    }
    // One wire a pair of nodes: plain cables, no rope.
    await expect(page.locator('[data-cable-rope^="keys>"]')).toHaveCount(0);

    // 2. The three rows into the group: one cable, its count on it.
    const rope = page.locator('[data-cable-rope="rows>g>control"]');
    await expect(rope).toHaveAttribute('data-cable-count', '3');
    const count = rope.locator('.oj-bundle__count');
    await page.mouse.move(5, 1290);
    await page.screenshot({ path: testInfo.outputPath('cables-rest.png') });

    // 2b. A plain cable let go on an input that lies under the cable's count lands on the input: while a
    // cable is in the air the cables are drawn over the cards, and the count must not take the release.
    const mixIn = page.locator('[data-canvas-node-root="mix"] [data-port-id="a"]');
    const middle = (box: { x: number; y: number; width: number; height: number }) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
    let place = { x: 1190, y: 1150 };
    const put = async (id: string, at: { x?: number; y?: number }) => {
        const was = JSON.stringify(await card(id).boundingBox());
        await page.evaluate((lines) => { for (const line of lines) (window as unknown as { __other: WebSocket }).__other.send(line); }, Object.entries(at).map(([axis, to]) => `layout set ${id}.${axis} ${to}`));
        // Moved by someone else, a card glides: it is there once it has left and stands still.
        let seen = was;
        await expect.poll(async () => {
            const now = JSON.stringify(await card(id).boundingBox());
            const there = now !== was && now === seen;
            seen = now;
            return there;
        }, { intervals: [120] }).toBe(true);
    };
    // A cable goes around a card before it. One that runs back, to the left, hangs behind it: the group and the keyboard change places for now.
    await put('rows', { x: 700 });
    await put('g', { x: 0 });
    // The paper may be drawn smaller than it is, so a step can fall short; the next goes on from there.
    for (let step = 0; step < 12; step++) {
        const pill = (await count.boundingBox())!;
        const socket = middle((await mixIn.boundingBox())!);
        if (socket.x > pill.x + 2 && socket.x < pill.x + pill.width - 2 && socket.y > pill.y + 2 && socket.y < pill.y + pill.height - 2) break;
        const aim = middle(pill);
        place = { x: Math.round(place.x + aim.x - socket.x), y: Math.round(place.y + aim.y - socket.y) };
        await put('mix', place);
    }
    const under = middle((await mixIn.boundingBox())!);
    const pill = (await count.boundingBox())!;
    expect(under.x).toBeGreaterThan(pill.x);
    expect(under.x).toBeLessThan(pill.x + pill.width);
    expect(under.y).toBeGreaterThan(pill.y);
    expect(under.y).toBeLessThan(pill.y + pill.height);
    // Slow enough that the release comes while the card is still unfolding, on any computer.
    const slow = await page.addStyleTag({ content: ':root { --motion-unfold: 20s linear !important; }' });
    await drag(page, page.locator('[data-canvas-node-root="lead"] [data-port-id="audio"]'), under, async () => {
        // The card unfolds under the cable, and the socket aimed at stays in front of the one that comes out from behind it.
        expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-port-id]')?.getAttribute('data-port-id'), under)).toBe('a');
        // In the air, the count lies over the input; nothing of the cable is a target.
        await expect(page.locator('.node-canvas.is-connecting')).toHaveCount(1);
        for (const part of ['.oj-bundle__hit', '.oj-bundle__count', '.oj-bundle__wire-hit']) {
            expect(await rope.locator(part).first().evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
        }
    });
    await slow.evaluate((style) => (style as Element).remove());
    await expect.poll(() => into('mix')).toEqual(['wire lead.audio -> mix.a']);
    await page.keyboard.press('Control+z');
    await expect.poll(() => into('mix')).toEqual([]);
    await put('mix', { x: 1190, y: 1150 });
    await put('g', { x: 600 });
    await put('rows', { x: 0 });

    // 3. Pointed at, it fans out into its three wires.
    await count.hover();
    await expect.poll(() => rope.locator('.oj-bundle__fan').evaluate((el) => Number(getComputedStyle(el).opacity))).toBeGreaterThan(0.9);
    await page.screenshot({ path: testInfo.outputPath('cables-fan.png') });

    // One wire picked from the fan, at a point of its own near the group, and deleted alone.
    const wireIds = await rope.locator('[data-cable-wire]').evaluateAll((els) => els.map((el) => el.getAttribute('data-cable-wire')!));
    expect(wireIds).toHaveLength(3);
    const last = wireIds[2]!;
    const point = await rope.locator(`[data-cable-wire="${last}"] .oj-cable__hit`).evaluate((path) => {
        const p = path as SVGPathElement;
        const at = p.getPointAtLength(p.getTotalLength() * 0.88);
        const screen = new DOMPoint(at.x, at.y).matrixTransform(p.getScreenCTM()!);
        return { x: screen.x, y: screen.y };
    });
    await page.mouse.move(point.x, point.y);
    await page.mouse.click(point.x, point.y);
    await expect(rope.locator(`[data-cable-wire="${last}"]`)).toHaveClass(/is-selected/);
    await expect(rope).not.toHaveClass(/is-selected/);
    await page.keyboard.press('Delete');
    await expect.poll(() => into('g')).toHaveLength(2);
    await expect(rope).toHaveAttribute('data-cable-count', '2');
    await page.keyboard.press('Control+z');
    await expect.poll(() => into('g')).toHaveLength(3);
    await expect(rope).toHaveAttribute('data-cable-count', '3');

    // 4. Chosen from its count, deleted whole; one undo brings it all back, one redo takes it all.
    await count.click();
    await expect(rope).toHaveClass(/is-selected/);
    await page.keyboard.press('Delete');
    await expect.poll(() => into('g')).toEqual([]);
    await expect(rope).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => into('g')).toHaveLength(3);
    await expect(rope).toHaveAttribute('data-cable-count', '3');
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => into('g')).toEqual([]);
    await page.keyboard.press('Control+z');
    await expect.poll(() => into('g')).toHaveLength(3);

    // 5. Dragged by its count onto the other node of the group: all three move, as one step.
    await page.mouse.move(5, 1290);
    await hangsStill(count);
    await drag(page, count, card('h'), async () => {
        await expect(page.locator('.oj-bundle.is-temp')).toHaveCount(1);
        await page.screenshot({ path: testInfo.outputPath('cables-drag.png') });
    });
    await expect.poll(() => into('h')).toHaveLength(3);
    expect(into('g')).toEqual([]);
    await expect(page.locator('[data-cable-rope="rows>h>control"]')).toHaveAttribute('data-cable-count', '3');
    await page.keyboard.press('Control+z');
    await expect.poll(() => into('g')).toHaveLength(3);
    expect(into('h')).toEqual([]);

    // 6. The rows of the keyboard from its handle onto the group's other node: by name, one step.
    await openCard(page, 'rows');
    await drag(page, handle('rows'), card('h'));
    await expect.poll(() => into('h')).toHaveLength(3);
    await expect(page.locator('[data-cable-rope="rows>h>control"]')).toHaveAttribute('data-cable-count', '3');
    await page.keyboard.press('Control+z');
    await expect.poll(() => into('h')).toEqual([]);

    // 7. An old project whose keyboard's rows went into a container: one cable once imported.
    await page.locator('input[type="file"]').setInputFiles(join(process.cwd(), 'src/core/__tests__/fixtures/old/rows-into-a-box.project.openjammer'));
    await expect(page.getByRole('dialog')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-cable-rope][data-cable-count="3"]')).toHaveCount(2, { timeout: 30_000 });
    await page.mouse.move(5, 1290);
    await page.screenshot({ path: testInfo.outputPath('cables-imported.png') });
});
