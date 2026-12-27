import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { keyboardOn } from './helpers/keyboardOn';

/**
 * Cables that show what travels in them, and two cards that join when they
 * are brought together (`src/components/Canvas/LiveCable.tsx`, `leanIn.ts`),
 * on the page's own engine and the patch the app starts with. Named
 * `*.core.spec.ts` so that Firefox and WebKit run it too (`journeys.yml`).
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

const card = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
/** The sound cable: the synth into the speakers. */
const sound = (page: Page) => page.locator('.oj-cable.oj-cable--audio').first();

async function open(page: Page): Promise<void> {
    await page.goto('/?core=web');
    for (const id of ['keys', 'synth', 'out']) await expect(card(page, id)).toBeVisible({ timeout: 30_000 });
    // The cards have come to rest, and the cables with them.
    await expect.poll(() => changes(sound(page), 12), { timeout: 20_000 }).toBe(1);
}

/** How many shapes a cable has in so many drawn frames: a browser in CI may draw only a few a second. One that moves is on the canvas (`liveCables.ts`). */
const changes = (cable: Locator, frames: number) =>
    cable.evaluate(async (path, frames) => {
        const shapes = new Set<string>();
        for (let frame = 0; frame < frames; frame++) {
            shapes.add(path.matches('[data-lent] .oj-cable') ? document.querySelector<HTMLCanvasElement>('.connections-live')!.toDataURL() : path.getAttribute('d')!);
            await new Promise(requestAnimationFrame);
        }
        return shapes.size;
    }, frames);

/** How much a cable carries, as it is seen: on the canvas it carries something. */
const signalOf = (group: Locator) => group.evaluate((cable) => (cable.matches('[data-lent]') ? 1 : Number(getComputedStyle(cable).getPropertyValue('--oj-cable-signal')) || 0));

type Core = { __ojCore: { session: { patch: { wires: Map<string, string> }; request(line: string): Promise<unknown> } } };
const wires = (page: Page) => page.evaluate(() => [...(window as unknown as Core).__ojCore.session.patch.wires].map(([input, output]) => `${output} -> ${input}`).sort());
const ask = (page: Page, line: string) => page.evaluate((line) => (window as unknown as Core).__ojCore.session.request(line), line);

/** Take a card by its head and bring it somewhere, in the hand until `drop`. */
async function carry(page: Page, id: string, by: [number, number]) {
    const box = (await card(page, id).locator('> *').first().boundingBox())!;
    const [x, y] = [box.x + 60, box.y + 14];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by[0], y + by[1], { steps: 8 });
}

test('a cable moves while sound is in it, and is still again after', async ({ page }) => {
    await open(page);
    const rest = await sound(page).getAttribute('d');
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(() => changes(sound(page), 18), { timeout: 10_000 }).toBeGreaterThan(5);
    await page.keyboard.up('KeyZ');
    await expect.poll(() => changes(sound(page), 12), { timeout: 10_000 }).toBe(1);
    expect(await sound(page).getAttribute('d')).toBe(rest);
});

test('the sound that comes out of a group is in its cable, outside and inside', async ({ page }) => {
    await open(page);
    await ask(page, 'group group.1 g synth');
    await expect.poll(() => wires(page)).toContain('g.audio -> out.audio');
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    const signal = () => signalOf(page.locator('.oj-cable-group').filter({ has: page.locator('.oj-cable--audio') }).first());
    await expect.poll(signal, { timeout: 10_000 }).toBeGreaterThan(0.1);
    // The group's card is lower than the canvas is high: its window comes out from under the timeline.
    await page.mouse.move(640, 60);
    await page.mouse.wheel(0, 500);
    await card(page, 'g').locator('.porthole').click();
    await expect(card(page, 'g/synth')).toBeVisible();
    await expect.poll(signal, { timeout: 10_000 }).toBeGreaterThan(0.1);
    await page.keyboard.up('KeyZ');
    await expect.poll(signal, { timeout: 10_000 }).toBe(0);
});

test('with reduced motion a cable keeps its shape while sound is in it, and still shows that there is some', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    const group = page.locator('.oj-cable-group').filter({ has: page.locator('.oj-cable--audio') }).first();
    const signal = () => signalOf(group);
    expect(await signal()).toBe(0);
    await keyboardOn(page);
    await page.keyboard.down('KeyZ');
    await expect.poll(signal, { timeout: 10_000 }).toBeGreaterThan(0.1);
    // Its line stays; that there is no wave in it either is `cableMotion.test.ts`'s.
    expect(await changes(group.locator('.oj-cable__hit'), 24)).toBe(1);
    await page.keyboard.up('KeyZ');
    await expect.poll(signal, { timeout: 10_000 }).toBe(0);
});

test('cards lie on layers of their own in WebKit, which draws them all anew at every swing of a cable, and nowhere else', async ({ page, browserName }) => {
    await open(page);
    expect(await card(page, 'synth').evaluate((root) => getComputedStyle(root).willChange)).toBe(browserName === 'webkit' ? 'transform' : 'auto');
});

test('two cards brought together are joined when let go, as one step of undo', async ({ page }) => {
    await open(page);
    const before = await wires(page);
    for (const input of ['synth.notes', 'synth.bend', 'synth.wheel', 'synth.pedal']) await ask(page, `unwire ${input}`);
    await expect.poll(() => wires(page)).toEqual(['synth.audio -> out.audio']);

    const place = () => card(page, 'keys').evaluate((node) => (node as HTMLElement).style.transform);
    const from = await place();

    // Near, and away again: nothing is joined.
    await carry(page, 'keys', [5, 5]);
    await expect(page.locator('.oj-cable.oj-cable--control')).not.toHaveCount(0);
    const { x, y } = (await card(page, 'keys').locator('> *').first().boundingBox())!;
    await page.mouse.move(x - 150, y + 100, { steps: 8 });
    await expect(page.locator('.oj-cable.oj-cable--control')).toHaveCount(0);
    await page.mouse.up();
    expect(await wires(page)).toEqual(['synth.audio -> out.audio']);
    await page.keyboard.press('Control+z');
    await expect.poll(place).toBe(from);

    await carry(page, 'keys', [5, 5]);
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(before);
    expect(await place()).not.toBe(from);
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toEqual(['synth.audio -> out.audio']);
    await expect.poll(place).toBe(from);
});

test('a card that has its cables is moved about and joins nothing', async ({ page }) => {
    await open(page);
    const before = await wires(page);
    await carry(page, 'synth', [30, 60]);
    await carry(page, 'synth', [-20, -10]);
    await page.mouse.up();
    expect(await wires(page)).toEqual(before);
});

test('a cable pulled out and let go on paper is out, and a miss takes nothing out', async ({ page }) => {
    await open(page);
    const before = await wires(page);
    const cables = page.locator('.oj-cable.oj-cable--audio');
    const socket = (await card(page, 'out').locator('[data-port-id]').first().boundingBox())!;
    const [x, y] = [socket.x + socket.width / 2, socket.y + socket.height / 2];
    const pull = async (to: [number, number]) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(...to, { steps: 8 });
        await expect(page.locator('.oj-cable.is-temp')).toHaveCount(1);
        await page.mouse.up();
        await expect(page.locator('.oj-cable.is-temp')).toHaveCount(0);
    };

    // Beside its socket, and on another card: it goes back in.
    await pull([x - 30, y]);
    const synth = (await card(page, 'synth').locator('> *').first().boundingBox())!;
    await pull([synth.x + synth.width / 2, synth.y + 14]);
    await expect(cables).toHaveCount(1);
    expect(await wires(page)).toEqual(before);

    await pull([x - 120, y - 150]);
    await expect(cables).toHaveCount(0);
    await expect.poll(() => wires(page)).toEqual(before.filter((wire) => !wire.endsWith('-> out.audio')));
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toEqual(before);
    await expect(cables).toHaveCount(1);

    // The keyboard's cable is three wires and one cable to the eye: all of it comes out, and back in.
    const notes = page.locator('.oj-bundle:not(.is-temp)');
    await expect(notes).toHaveCount(1);
    const input = (await card(page, 'synth').locator('[data-port-id]').first().boundingBox())!;
    await page.mouse.move(input.x + input.width / 2, input.y + input.height / 2);
    await page.mouse.down();
    await page.mouse.move(input.x - 60, input.y + 200, { steps: 8 });
    await expect(page.locator('.oj-bundle.is-temp')).toHaveCount(1);
    await expect(notes).toHaveCount(0);
    // The drag marks no text: WebKit lays the accent over everything between two marked words.
    expect(await page.evaluate(() => getSelection()!.toString())).toBe('');
    await page.mouse.up();
    await expect.poll(() => wires(page)).toEqual(['synth.audio -> out.audio']);
    await expect(notes).toHaveCount(0);
    await page.keyboard.press('Control+z');
    await expect.poll(() => wires(page)).toEqual(before);
    await expect(notes).toHaveCount(1);
});

test('a cable to a card right under its own goes around in a loop, behind neither of them', async ({ page }) => {
    await open(page);
    for (const place of ['synth place x=440 y=0', 'out place x=440 y=260']) expect(await ask(page, `layout node ${place}`)).toMatchObject({ ok: true });
    /** How much of it lies behind a card, but for the little from each socket to the side of its card. */
    const hidden = () => sound(page).evaluate((path) => {
        const line = path as SVGPathElement;
        const long = line.getTotalLength();
        const cards = [...document.querySelectorAll('.oj-node')].map((node) => node.getBoundingClientRect());
        return Array.from({ length: 200 }, (_, i) => 30 + ((long - 60) * i) / 199).filter((at) => {
            const { x, y } = line.getPointAtLength(at).matrixTransform(line.getScreenCTM()!);
            return cards.some((card) => x > card.left && x < card.right && y > card.top && y < card.bottom);
        }).length;
    });
    // Long once the cards are where they were put: side by side, as they were, nothing hides it either.
    await expect.poll(() => sound(page).evaluate((path) => (path as SVGPathElement).getTotalLength()), 'out and back again').toBeGreaterThan(400);
    await expect.poll(hidden).toBe(0);
});

test('two cables in one socket lie side by side, and the one that is taken comes out alone', async ({ page }) => {
    // It waits for the cables to hang still five times, and a browser in CI draws slowly.
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 2000, height: 1000 });
    await open(page);
    const sounds = page.locator('.oj-cable.oj-cable--audio:not(.is-temp)');
    // A card stands before the speakers: both cables go around it, side by side below it.
    const places = ['keys place x=-440 y=0', 'synth place x=-80 y=0', 'second place x=-80 y=240', 'wall place x=520 y=-100', 'out place x=1120 y=-60'].map((place) => `layout node ${place}`);
    for (const line of ['node second audio.poly', 'node wall audio.gain', ...places, 'node mix audio.mix', 'unwire out.audio', 'wire synth.audio -> mix.a', 'wire second.audio -> mix.b', 'wire mix.audio -> out.audio']) expect(await ask(page, line), line).toMatchObject({ ok: true });
    await expect(sounds).toHaveCount(2);
    /** Where each cable ends, in canvas points, from the top. */
    const ends = () => sounds.evaluateAll((all) => all.map((path) => path.getAttribute('d')!.trim().split(/[ ,]+/).slice(-2).map(Number)).sort((a, b) => a[1]! - b[1]!));
    await expect.poll(async () => { const [a, b] = await ends(); return Math.round(b![1]! - a![1]!); }).toBe(10);

    /** A point on the line of a cable at rest, so many pixels before its socket. */
    const on = async (id: string, before: number) => {
        // While the two swing, it would be somewhere else by the time it is pressed.
        for (const cable of await sounds.all()) await expect.poll(() => changes(cable, 12), { timeout: 20_000 }).toBe(1);
        return page.locator(`[data-cable="${id}"] .oj-cable__hit`).evaluate((path, before) => {
            const line = path as SVGPathElement;
            const at = line.getPointAtLength(line.getTotalLength() - before).matrixTransform(line.getScreenCTM()!);
            return { x: at.x, y: at.y };
        }, before);
    };
    const all = await wires(page);
    const pull = async ({ x, y }: { x: number; y: number }, by: [number, number]) => {
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + by[0], y + by[1], { steps: 8 });
        await expect(page.locator('.oj-cable.is-temp')).toHaveCount(1);
        await page.mouse.up();
        await expect(page.locator('.oj-cable.is-temp')).toHaveCount(0);
    };

    // By its body: a short pull takes nothing out.
    await pull(await on('mix.a', 60), [10, 30]);
    expect(await wires(page)).toEqual(all);

    /** A point where both cables are under the pointer, nearer to the line of this one. */
    const over = async (id: string, other: string) => {
        await on(id, 0);
        return page.evaluate(([id, other]) => {
            const [mine, its] = [id, other].map((key) => {
                const path = document.querySelector<SVGPathElement>(`[data-cable="${key}"] .oj-cable__hit`)!;
                return Array.from({ length: Math.floor(path.getTotalLength() / 4) }, (_, i) => path.getPointAtLength(i * 4).matrixTransform(path.getScreenCTM()!));
            });
            for (const a of mine!) {
                const b = its!.find((point) => Math.abs(point.x - a.x) < 3 && Math.abs(point.y - a.y) < 9);
                // On a whole pixel: that is all a mouse event says.
                const at = b && { x: Math.round(a.x), y: Math.round(a.y + (b.y - a.y) * 0.2) };
                const under = at ? document.elementsFromPoint(at.x, at.y) : [];
                if (under[0]?.matches('.oj-cable__hit') && under.filter((one) => one.matches('.oj-cable__hit')).length === 2) return at;
            }
            return undefined;
        }, [id, other]);
    };

    // In the gap they lie over each other. The one that is pointed at comes, and the other
    // goes on into the speakers by itself, in the middle of the socket.
    for (const [id, other, left] of [['mix.a', 'mix.b', 'second.audio -> out.audio'], ['mix.b', 'mix.a', 'synth.audio -> out.audio']] as const) {
        const at = (await over(id, other))!;
        expect(at, 'a point that both cables are under').toBeDefined();
        await pull(at, [-20, 130]);
        await expect(sounds).toHaveCount(1);
        await expect.poll(async () => (await wires(page)).filter((wire) => wire.endsWith('-> out.audio') || wire.startsWith('mix.'))).toEqual([left]);
        await page.keyboard.press('Control+z');
        await expect.poll(() => wires(page)).toEqual(all);
        await expect(sounds).toHaveCount(2);
    }

    // By the socket: the lower one, which comes from the second synth below.
    const socket = (await card(page, 'out').locator('[data-port-id]').first().boundingBox())!;
    await page.mouse.move(socket.x + socket.width / 2, socket.y + socket.height / 2 + 5);
    await page.mouse.down();
    await page.mouse.move(socket.x - 120, socket.y - 150 + socket.height, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await wires(page)).filter((wire) => wire.endsWith('-> out.audio'))).toEqual(['synth.audio -> out.audio']);
    await expect(sounds).toHaveCount(1);
});
