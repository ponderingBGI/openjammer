import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { installWebMidiShim, VirtualMidiInput } from './helpers/midi';
import { endPlaying, needsPageCore, showArrangement } from './journeys/coreSupport';

/** The pitch strip of a MIDI keyboard, pushed while a key is held, is heard again when the song plays it. */

needsPageCore();

/** The key that is heard now, in Hz; 0 in silence. Only up to 300 Hz: the synth moves as it sounds, and its overtones are at times louder than the key. */
const pitch = (page: Page) => page.evaluate(async () => {
    const web = (window as unknown as { __ojWebCore: { context: AudioContext; node: AudioWorkletNode; tones?: AnalyserNode } }).__ojWebCore;
    if (!web.tones) {
        web.tones = web.context.createAnalyser();
        web.tones.fftSize = 8192;
        web.tones.smoothingTimeConstant = 0;
        web.node.connect(web.tones);
    }
    const loud = new Float32Array(web.tones.frequencyBinCount);
    web.tones.getFloatFrequencyData(loud);
    const top = Math.round(300 * web.tones.fftSize / web.context.sampleRate);
    const most = loud.subarray(0, top).reduce((best, level, bin) => (level > loud[best]! ? bin : best), 0);
    return loud[most]! > -60 ? most * web.context.sampleRate / web.tones.fftSize : 0;
});
const bends = (page: Page) => page.evaluate(() =>
    [...(window as unknown as { __ojCore: { session: { song: { nodes: Map<string, { kind: string; sets: Map<string, string> }> } } } }).__ojCore.session.song.nodes.values()]
        .filter(({ kind }) => kind === 'midi').map(({ sets }) => sets.get('bend') ?? ''));

test('a bend that was played is in the song, and leaves the instrument in tune', async ({ page }) => {
    await installWebMidiShim(page, { name: 'Minilab3 MIDI', granted: true });
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await showArrangement(page);
    const midi = new VirtualMidiInput(page);
    await midi.note(57, 110, 600);
    await expect.poll(() => pitch(page)).toBe(0);

    // The A below the middle C, 220 Hz, and up by two semitones to 247 Hz.
    const key = midi.note(57, 110, 3000);
    await expect.poll(() => pitch(page)).toBeGreaterThan(210);
    expect(await pitch(page)).toBeLessThan(230);
    await midi.bend(0, 1);
    await expect.poll(() => pitch(page)).toBeGreaterThan(240);
    await key;
    await midi.bend(1, 0);

    // Playing the song takes along what was played.
    await endPlaying(page);
    const seen: number[] = [];
    await page.keyboard.press('Space');
    await expect.poll(() => bends(page)).toContainEqual(expect.stringMatching(/:1 /));
    await expect.poll(async () => { seen.push(await pitch(page)); return seen.some((hz) => hz > 240 && hz < 254); }, { intervals: [50], timeout: 10_000 }).toBe(true);
    expect(seen.some((hz) => hz > 210 && hz < 230)).toBe(true);
    await page.keyboard.press('Space');
    await expect.poll(() => pitch(page)).toBe(0);

    const again = midi.note(57, 110, 1200);
    await expect.poll(() => pitch(page)).toBeGreaterThan(210);
    expect(await pitch(page)).toBeLessThan(230);
    await again;
});
