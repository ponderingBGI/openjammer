import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';

/**
 * Asking on the canvas, on the engine in the page, with the service at
 * OpenRouter played by the test: Ctrl+K at a node, an ask before anybody
 * signed in, the key pasted in the same field, and the ask goes off by itself.
 * The canvas is the person's all the while, the new node is in sight, and one
 * Ctrl+Z takes it away.
 */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);
const field = (page: Page) => page.getByRole('combobox', { name: 'Say what you want' });
const turn = (...output: unknown[]) => ({
    status: 200,
    headers: { 'content-type': 'text/event-stream', 'access-control-allow-origin': '*' },
    body: `data: ${JSON.stringify({ type: 'response.completed', response: { output } })}\n\n`,
});

const tool = (page: Page, name: string, args: unknown) =>
    page.evaluate(([name, args]) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool(name, args), [name, args] as const);

/** It has come to rest: the field grows as it opens. */
async function stands(one: Locator): Promise<void> {
    let last = '';
    await expect.poll(async () => last === (last = JSON.stringify(await one.boundingBox())), { intervals: [120] }).toBe(true);
}

/** The nodes whose cards lie under something. */
const cardsUnder = (page: Page, over: string) =>
    page.locator(over).last().evaluate((element) => {
        const box = element.getBoundingClientRect();
        const cards = [...document.querySelectorAll('.oj-node')].map((card) => ({ id: card.querySelector('[data-node-id]')?.getAttribute('data-node-id'), box: card.getBoundingClientRect() }));
        return cards.filter(({ box: card }) => box.left < card.right && card.left < box.right && box.top < card.bottom && card.top < box.bottom).map(({ id }) => id);
    });

/** The card lies on nothing, and all of it is in sight once the canvas has stepped back for it. */
async function landed(page: Page, id: string): Promise<void> {
    const { width, height } = page.viewportSize()!;
    await expect
        .poll(() =>
            page.locator('.oj-node').evaluateAll((all, [made, width, height]) => {
                const cards = all.map((card) => ({ id: card.querySelector('[data-node-id]')?.getAttribute('data-node-id'), box: card.getBoundingClientRect() }));
                const { box } = cards.find(({ id }) => id === made)!;
                const covered = cards.filter(({ id, box: other }) => id !== made && box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom);
                return { inSight: box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height, covered: covered.map(({ id }) => id) };
            }, [id, width, height] as const),
        )
        .toEqual({ inSight: true, covered: [] });
}

test('the key of the field starts anew where it asks who pays', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('make it sound like rain on a tin roof');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('button', { name: 'Sign in with OpenRouter' })).toBeVisible();
    await page.keyboard.press('ControlOrMeta+k');
    const field = page.getByRole('combobox', { name: 'Say what you want' });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue('');
    // A letter is typed, and no shortcut.
    await page.keyboard.type('reverb');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-canvas-node-root="reverb"]')).toBeVisible();
});

test('an ask waits for an account in its own field, works while the person goes on, and is one undo', async ({ page }) => {
    const asked: Array<{ input: Array<{ content?: string; output?: string }> }> = [];
    let answer!: () => void;
    const thinking = new Promise<void>((resolve) => (answer = resolve));
    await page.route('https://openrouter.ai/api/v1/responses', async (route) => {
        asked.push(route.request().postDataJSON() as (typeof asked)[number]);
        if (asked.length === 1) {
            await thinking;
            return route.fulfill(turn({ type: 'function_call', call_id: 'c1', name: 'edit', arguments: JSON.stringify({ lines: 'node echo audio.delay time=0.375' }) }));
        }
        return route.fulfill(turn({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'An echo, not wired yet.' }] }));
    });
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });

    const synth = (await node(page, 'synth').boundingBox())!;
    await page.mouse.move(synth.x + synth.width / 2, synth.y + 12);
    await page.keyboard.press('Control+k');
    await field(page).fill('put an echo after this');
    await expect.poll(() => cardsUnder(page, '.ask-field')).toEqual([]);
    await page.keyboard.press('Enter');
    // Nobody pays yet: the same field asks who does.
    const key = page.getByLabel('A key from Claude, OpenAI or OpenRouter');
    await expect(key).toBeVisible();
    expect(asked).toHaveLength(0);
    await key.fill('sk-or-v1-0123456789abcdef0123456789abcdef');
    await expect.poll(() => asked.length).toBe(1);
    expect(asked[0]!.input[0]!.content).toContain('They point at: synth');

    // While it thinks the field is gone, and the canvas answers to the person: they start another ask.
    await expect(field(page)).toHaveCount(0);
    await expect(page.getByRole('status').filter({ hasText: 'put an echo after this' })).toBeVisible();
    await page.mouse.move(700, 600);
    await page.keyboard.press('Control+k');
    await expect(field(page)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(field(page)).toHaveCount(0);

    answer();
    await expect(node(page, 'echo')).toBeVisible();
    await expect(page.getByRole('status').filter({ hasText: 'An echo, not wired yet.' })).toBeVisible();
    expect(asked[1]!.input.at(-1)!.output).toContain('Done.');

    await landed(page, 'echo');

    await page.keyboard.press('Control+z');
    await expect(node(page, 'echo')).toHaveCount(0);
    await expect(node(page, 'synth')).toBeVisible();
});

test('who asks to play with the keys can play at once: they are on, and Esc makes them shortcuts again', async ({ page }) => {
    await page.route('https://openrouter.ai/api/v1/responses', (route) => route.fulfill(
        (route.request().postDataJSON() as { input: unknown[] }).input.length === 1
            ? turn({ type: 'function_call', call_id: 'c1', name: 'edit', arguments: JSON.stringify({ lines: 'kind synth instrument.electric-piano\nkeys on' }) })
            : turn({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Press any letters.' }] }),
    ));
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const isOn = page.locator('[data-core-keys-on]').first();
    await expect(isOn).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.press('Control+k');
    await field(page).fill('I just want to press keys and have it sound nice');
    await page.keyboard.press('Enter');
    await page.getByLabel('A key from Claude, OpenAI or OpenRouter').fill('sk-or-v1-0123456789abcdef0123456789abcdef');
    await expect(page.getByRole('status').filter({ hasText: 'Press any letters.' })).toBeVisible();
    await expect(isOn).toHaveAttribute('aria-pressed', 'true');

    await page.keyboard.press('z');
    await expect(page.getByTestId('ink')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(isOn).toHaveAttribute('aria-pressed', 'false');
});

test('a name is a command: it adds the node without asking anybody', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const before = await page.locator('[data-canvas-node-root]').count();
    await page.mouse.move(700, 600);
    await page.keyboard.press('Control+k');
    await field(page).fill('reverb');
    await expect(page.getByRole('option').first()).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(before + 1);
    await expect(field(page)).toHaveCount(0);
    await landed(page, 'reverb');
});

test('an ask at the timeline opens just above it and is about the clip that is chosen there', async ({ page }) => {
    const asked: Array<{ input: Array<{ content?: string }> }> = [];
    await page.route('https://openrouter.ai/api/v1/responses', (route) => {
        asked.push(route.request().postDataJSON() as (typeof asked)[number]);
        return route.fulfill(
            asked.length === 1
                ? turn({ type: 'function_call', call_id: 'c1', name: 'edit', arguments: JSON.stringify({ lines: 'chosen +12' }) })
                : turn({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'An octave higher.' }] }),
        );
    });
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await tool(page, 'edit', { lines: 'track lead -> synth\nnotes lead 1 C4 E4 G4 C5' })).toMatchObject({ ok: true });

    const clip = page.locator('.arrangement-clip').first();
    await clip.click({ position: { x: 30, y: 8 } });
    await page.keyboard.press('Control+k');
    await field(page).fill('an octave higher');
    const dock = (await page.locator('.oj-dock-edge').boundingBox())!;
    await expect.poll(async () => {
        const box = (await page.locator('.ask-field').boundingBox())!;
        return box.y + box.height <= dock.y;
    }).toBe(true);
    await page.keyboard.press('Enter');
    await page.getByLabel('A key from Claude, OpenAI or OpenRouter').fill('sk-or-v1-0123456789abcdef0123456789abcdef');
    await expect(page.getByRole('status').filter({ hasText: 'An octave higher.' })).toBeVisible();
    expect(asked[0]!.input[0]!.content).toContain('lead, bar 1: the clip\n');
    expect((await tool(page, 'look', { what: 'patch' })).text).toContain('notes lead 1 C5 E5 G5 C6');

    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await tool(page, 'look', { what: 'patch' })).text).toContain('notes lead 1 C4 E4 G4 C5');
});

test('the empty field is a shelf of what can be added: by a press, by the arrows, or pulled out by hand', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const all = page.locator('[data-canvas-node-root]');
    const before = await all.count();
    const things = page.getByRole('option');
    const chosen = page.locator('[role="option"][aria-selected="true"]');
    // What the canvas's right-click calls (`openAsk`).
    const open = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('openjammer:ask', { detail: { at: { x: 420, y: 420 } } })));
    await open();
    await expect(things).toHaveText(['Keys', 'Synth', 'Piano', 'Drums', 'Sampler', 'Microphone', 'Looper', 'Steps', 'Filter', 'Distortion', 'Delay', 'Reverb', 'Morph']);
    await expect(chosen).toHaveCount(0);
    // A word looks through everything there is.
    await page.keyboard.type('gain');
    await expect(things.first()).toHaveText('Gain');
    await field(page).fill('');
    // Down is a row, right the next one, and up from the first row the words again.
    for (const [key, name] of [['ArrowDown', 'Keys'], ['ArrowRight', 'Synth'], ['ArrowDown', 'Looper'], ['ArrowLeft', 'Microphone'], ['ArrowUp', 'Keys']] as const) {
        await page.keyboard.press(key);
        await expect(chosen).toHaveText(name);
    }
    await page.keyboard.press('ArrowUp');
    await expect(chosen).toHaveCount(0);
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(all).toHaveCount(before + 1);
    await expect(field(page)).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(all).toHaveCount(before);

    // Let go beside the canvas, nothing is added.
    const pull = async (name: string, to: { x: number; y: number }) => {
        await open();
        const tile = things.filter({ hasText: name });
        await expect(tile).toBeVisible();
        await stands(tile);
        await tile.hover();
        await page.mouse.down();
        await page.mouse.move(to.x + 40, to.y + 20, { steps: 6 });
        await page.mouse.move(to.x, to.y, { steps: 4 });
        await expect(page.locator('.ask-hand')).toContainText(name);
    };
    const lane = (await page.locator('.arrangement-surface').boundingBox())!;
    await pull('Reverb', { x: lane.x + lane.width / 2, y: lane.y + lane.height - 20 });
    await page.mouse.up();
    await expect(page.locator('.ask-hand')).toHaveCount(0);
    await expect(all).toHaveCount(before);
    await page.keyboard.press('Escape');

    // Into the cable between the synth and the speaker, a little beside it.
    const middle = await page.locator('.oj-cable-group:has([data-wire]) .oj-cable--audio').first().evaluate((path) => {
        const line = path as SVGPathElement;
        const at = line.getPointAtLength(line.getTotalLength() / 2).matrixTransform(line.getScreenCTM()!);
        return { x: at.x, y: at.y };
    });
    const between = { x: middle.x, y: middle.y + 18 };
    await pull('Reverb', between);
    await expect(page.locator('.ask-hand__card')).toHaveClass(/is-in/);
    await page.mouse.up();
    await expect(node(page, 'reverb')).toBeVisible();
    await expect.poll(async () => (await tool(page, 'look', { what: 'patch' })).text).toMatch(/synth\.audio -> reverb\.audio[\s\S]*reverb\.audio -> out\.audio/);

    // An instrument goes onto the timeline: the place for its track shows, and it has one.
    const heads = page.locator('.arrangement-track__header');
    await pull('Piano', { x: lane.x + lane.width / 2, y: lane.y + lane.height - 20 });
    await expect(page.locator('.arrangement-next-lane')).toHaveClass(/is-awaited/);
    await page.mouse.up();
    await expect(node(page, 'piano')).toBeVisible();
    await expect(heads).toHaveCount(2);
    await expect(heads.nth(1)).toContainText('Piano');
    await expect(page.locator('.arrangement-next-lane')).not.toHaveClass(/is-awaited/);
    // An effect goes onto the lane under the hand, which lights up.
    const track = page.locator('.arrangement-track').nth(1);
    const on = (await track.boundingBox())!;
    await pull('Delay', { x: lane.x + lane.width / 2, y: on.y + on.height / 2 });
    await expect(track).toHaveClass(/is-selected/);
    await page.mouse.up();
    await expect(node(page, 'delay')).toBeVisible();
    await expect.poll(async () => (await tool(page, 'look', { what: 'patch' })).text).toMatch(/piano\.audio -> delay\.audio/);
});

test('"save it as a file" downloads the song when the page runs its own engine', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await tool(page, 'edit', { lines: 'track lead -> synth\nnotes lead 1 C4 E4 G4 C5' })).toMatchObject({ ok: true });
    const download = page.waitForEvent('download', { timeout: 60_000 });
    const answer = await tool(page, 'export_song', { sampleRate: 48000, bitDepth: '16', format: 'flac', tail: { mode: 'auto' } });
    expect(answer.text).toMatch(/downloaded as .+\.flac/);
    expect(readFileSync(await (await download).path()).subarray(0, 4).toString('latin1')).toBe('fLaC');
});

test('Tidy up, typed, lays out cards that lie on each other, and is one undo', async ({ page }) => {
    await page.goto('/?core=web');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    expect(await tool(page, 'edit', { lines: 'node echo audio.delay\nnode low audio.lowpass\nwire synth.audio -> low.audio\nwire low.audio -> echo.audio\nwire echo.audio -> out.audio' })).toMatchObject({ ok: true });
    await landed(page, 'echo');
    const placeOf = async (id: string) => (await node(page, id).locator('.oj-node').boundingBox())!;
    // The canvas steps back for the new cards: what is grabbed must stand still.
    let last = '';
    await expect.poll(async () => last === (last = JSON.stringify(await placeOf('echo'))), { intervals: [150] }).toBe(true);
    const [echo, low] = [await placeOf('echo'), await placeOf('low')];
    await page.mouse.move(echo.x + echo.width / 2, echo.y + 10);
    await page.mouse.down();
    await page.mouse.move(low.x + low.width / 2 - 20, low.y + 40, { steps: 8 });
    await page.mouse.up();
    await expect.poll(async () => (await placeOf('echo')).x < (await placeOf('low')).x).toBe(true);

    await page.mouse.move(700, 600);
    await page.keyboard.press('Control+k');
    await field(page).fill('tidy');
    await expect(page.getByRole('option').first()).toHaveText('Tidy up');
    await page.keyboard.press('Enter');
    const order = async () => (await Promise.all(['synth', 'low', 'echo', 'out'].map(async (id) => ({ id, x: (await placeOf(id)).x })))).sort((a, b) => a.x - b.x).map(({ id }) => id);
    await expect.poll(order).toEqual(['synth', 'low', 'echo', 'out']);
    for (const id of ['synth', 'low', 'echo', 'out']) await landed(page, id);
    await page.keyboard.press('Control+z');
    await expect.poll(async () => (await placeOf('echo')).x < (await placeOf('low')).x).toBe(true);
});
