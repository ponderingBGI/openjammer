import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim, VirtualMidiInput } from './helpers/midi';
import { needsPageCore } from './journeys/coreSupport';

/** Two sounds under one keyboard, by name: at once, or one for each hand (`sharedKeys.ts`). */

needsPageCore();

type Core = { __ojCore: { session: { patch: { wires: Map<string, string>; nodes: Map<string, { kind: string; sets: Map<string, string> }> } } } };
interface Song { tracks: { ref: string; clips: { sourceId: string; startTick: number }[] }[]; sources: Record<string, { notes?: { pitch: number; tick: number }[] }> }
type Bridge = { __openjammerE2E: { snapshot(): Song | null; graphSnapshot(): { connections: { sourceNodeId: string; targetNodeId: string; targetPortId: string }[] } } };

/** What each card between the keys and an instrument lets through. */
const parts = (page: Page) => page.evaluate(() => {
    const { wires, nodes } = (window as unknown as Core).__ojCore.session.patch;
    return Object.fromEntries([...wires].flatMap(([to, from]) => {
        const node = nodes.get(from.split('.')[0]!);
        return node?.kind === 'note.range' ? [[to.split('.')[0]!, Object.fromEntries(node.sets)]] : [];
    }));
});
/** What the notes of the keys go to, as the canvas shows it. */
const under = (page: Page) => page.evaluate(() => (window as unknown as Bridge).__openjammerE2E.graphSnapshot().connections
    .flatMap(({ sourceNodeId, targetNodeId, targetPortId }) => (sourceNodeId === 'keys' && targetPortId === 'notes' ? [targetNodeId] : [])).sort());
/** For each instrument its clips: where they are, and the notes in them. */
const clips = (page: Page) => page.evaluate(() => {
    const song = (window as unknown as Bridge).__openjammerE2E.snapshot();
    return Object.fromEntries((song?.tracks ?? []).map(({ ref, clips }) => [ref, clips.map(({ startTick, sourceId }) => [startTick / 3840, ...(song!.sources[sourceId]?.notes ?? []).map(({ pitch }) => pitch)])]));
});

async function say(page: Page, words: string): Promise<void> {
    await page.keyboard.press('Control+k');
    await page.keyboard.type(words);
    await page.keyboard.press('Enter');
}

async function opened(page: Page): Promise<VirtualMidiInput> {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    const midi = new VirtualMidiInput(page);
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(5, 120);
    await midi.turn(74, 60, 61);
    await expect(page.locator('[data-canvas-node-root="keys"]')).toBeVisible();
    return midi;
}

test('a split keyboard plays a bass on the left, and keeps each hand in a lane of its own', async ({ page }) => {
    const midi = await opened(page);
    await say(page, 'split keyboard');
    await expect.poll(() => parts(page)).toEqual({ bass: { high: '59' }, synth: { low: '60' } });
    await expect.poll(() => under(page)).toEqual(['range', 'range2']);
    await midi.note(40, 100, 120, 0);
    await midi.note(72, 100, 120, 0);

    await page.keyboard.press('Enter');
    await expect.poll(() => clips(page)).toEqual({ bass: [[0, 40]], synth: [[0, 72]] });
    // One step kept both, and one takes both back.
    await page.keyboard.press('Control+z');
    await expect.poll(async () => Object.values(await clips(page)).flat()).toEqual([]);
    await page.keyboard.press('Control+Shift+z');
    await expect.poll(() => clips(page)).toEqual({ bass: [[0, 40]], synth: [[0, 72]] });

    // Split elsewhere, and one sound again.
    await say(page, 'split at c3');
    // Each stands before its track now, in whichever order the patch has them.
    await expect.poll(async () => Object.values(await parts(page)).sort((a) => ('high' in a ? -1 : 1))).toEqual([{ high: '47' }, { low: '48' }]);
    await say(page, 'unsplit');
    await expect.poll(() => parts(page)).toEqual({});
});

test('two sounds played at once are kept together, also where one of them has a part already', async ({ page }) => {
    const midi = await opened(page);
    await midi.note(60, 100, 120, 0);
    await page.keyboard.press('Enter');
    await expect.poll(() => clips(page)).toEqual({ synth: [[0, 60]] });

    await say(page, 'layer strings');
    await expect.poll(() => under(page)).toEqual(['strings', 'synth']);
    await midi.note(64, 100, 120, 0);
    await page.keyboard.press('Enter');
    await expect.poll(() => clips(page)).toEqual({ synth: [[0, 60], [1, 64]], strings: [[1, 64]] });
});
