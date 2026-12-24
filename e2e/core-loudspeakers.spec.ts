import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import type { Arrangement } from '../src/song/types';

/** An open microphone in a room with loudspeakers: what the page plays comes back into it, later and thinner, and somebody can sing to it. */

test.skip(!existsSync(join(import.meta.dirname, '..', 'public', 'core-web', 'index.json')), 'the engine for a page is not staged: run `bun run build:core-web`');

/** The page's sound goes to the speaker, and from there into the only microphone there is. */
function room(): void {
    localStorage.setItem('openjammer-input', 'off');
    const connect = AudioNode.prototype.connect as (this: AudioNode, to: AudioNode | AudioParam, ...rest: number[]) => AudioNode;
    let heard: MediaStreamAudioDestinationNode | undefined;
    let sum: GainNode | undefined;
    AudioNode.prototype.connect = function (this: AudioNode, to: AudioNode | AudioParam, ...rest: number[]) {
        if (to === this.context.destination && !heard) {
            const context = this.context as AudioContext;
            heard = context.createMediaStreamDestination();
            sum = context.createGain();
            connect.call(sum, heard);
            for (const [late, loud] of [[0.09, 0.5], [0.113, -0.2], [0.141, 0.12]] as const) {
                const [air, wall, thin] = [context.createDelay(1), context.createGain(), context.createBiquadFilter()];
                air.delayTime.value = late;
                wall.gain.value = loud;
                thin.type = 'highpass';
                thin.frequency.value = 200;
                for (const [from, into] of [[this, air], [air, wall], [wall, thin], [thin, sum]] as const) connect.call(from, into);
            }
            const [voice, wavers, much, loud] = [context.createOscillator(), context.createOscillator(), context.createGain(), context.createGain()];
            voice.type = 'sawtooth';
            voice.frequency.value = 262;
            wavers.frequency.value = 5.5;
            much.gain.value = 4;
            loud.gain.value = 0;
            connect.call(wavers, much);
            connect.call(much, voice.frequency);
            connect.call(voice, loud);
            connect.call(loud, sum);
            voice.start();
            wavers.start();
            Object.assign(window, { __sing: (on: boolean) => { loud.gain.value = on ? 0.15 : 0; } });
        }
        return connect.call(this, to, ...rest);
    } as typeof AudioNode.prototype.connect;
    navigator.mediaDevices.getUserMedia = async () => heard!.stream.clone();
    // Straight from one to the other: a browser's stream between them loses some of the sound on a busy computer.
    AudioContext.prototype.createMediaStreamSource = function (this: AudioContext) { const same = this.createGain(); connect.call(sum!, same); return same as unknown as MediaStreamAudioSourceNode; };
}

const edit = (page: Page, lines: string[]) =>
    page.evaluate((lines) => (window as unknown as { __openjammerE2E: { agentTool(name: string, args: unknown): Promise<{ ok: boolean; text: string }> } }).__openjammerE2E.agentTool('edit', { lines }), lines.join('\n'));
const sing = (page: Page, on: boolean) => page.evaluate((on) => (window as unknown as { __sing(on: boolean): void }).__sing(on), on);
/** The sounds in the song. */
const sounds = (page: Page) => page.evaluate(() => {
    const song = (window as unknown as { __openjammerE2E: { snapshot(): Arrangement } }).__openjammerE2E.snapshot();
    return song.tracks.flatMap(({ clips }) => clips).filter(({ sourceId }) => song.sources?.[sourceId]?.kind === 'audio').length;
});

test('the song that comes back out of the loudspeakers does not go into the song, and what is sung over it does', async ({ page }) => {
    await page.addInitScript(room);
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="synth"]')).toBeVisible({ timeout: 30_000 });
    await page.mouse.click(1000, 120);
    expect(await edit(page, ['node mic audio.in', 'track riff -> synth', 'notes riff 1 x8 C3 E3 G3 C4'])).toMatchObject({ ok: true });
    await page.locator('[data-canvas-node-root="mic"]').getByRole('button', { name: /^Listen with/ }).click();
    const ink = page.getByTestId('ink');

    await page.keyboard.press('Space');
    await expect(ink).toBeVisible({ timeout: 15_000 });
    await page.waitForTimeout(6500);
    await page.keyboard.press('Space');
    // Played again, the song would have it in it.
    await page.keyboard.press('Space');
    await page.waitForTimeout(2500);
    expect(await sounds(page)).toBe(0);

    await sing(page, true);
    await page.waitForTimeout(2000);
    await sing(page, false);
    await page.waitForTimeout(2000);
    await page.keyboard.press('Space');
    await page.keyboard.press('Space');
    await expect.poll(() => sounds(page)).toBe(1);
    await page.keyboard.press('Space');
});
