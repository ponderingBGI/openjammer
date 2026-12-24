import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from './helpers/coreTest';
import { askEngine, editsSaved, loudness, touchPage } from './journeys/coreSupport';

/**
 * A song in the page's own engine (`audio.player`): its file is read in a
 * worker and never given to the engine that sounds, which plays it on the
 * transport's beat. It is there again after a reload.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

/** The loop of `core/examples/deck.oj`: 8 beats at 124 BPM, a FLAC file. */
const SONGS = join(import.meta.dirname, '..', 'core', 'examples', 'deck.oj.blobs');
const [HASH] = readdirSync(SONGS) as [string];

type Core = { __ojCore: { session: { edit(lines: string[]): Promise<{ ok: boolean }>; sendBlob(hash: string, bytes: Uint8Array): Promise<{ ok: boolean }> } } };
const node = (page: Page, id: string) => page.locator(`[data-canvas-node-root="${id}"]`);

/** What an output of the deck says now. */
const said = async (page: Page, port: string) => Number((await askEngine(page, `watch deck.${port}`)).find((line) => line.startsWith(`value deck.${port} `))?.split(' ')[2]);

test('a song plays on the transport\'s beat, and is there after a reload', async ({ page }) => {
    await page.goto('/');
    await expect(node(page, 'synth')).toBeVisible({ timeout: 30_000 });
    const kept = await page.evaluate(
        async ([hash, file]) => {
            const { session } = (window as unknown as Core).__ojCore;
            const lines = ['node clock ctl.transport bpm=128 autoplay=1', `node deck audio.player song=blob:${hash}:loop.flac repeat=1 start=1`, 'unwire out.audio', 'wire deck.audio -> out.audio'];
            const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
            return (await session.edit(lines)).ok && (await session.sendBlob(hash, bytes)).ok;
        },
        [HASH, readFileSync(join(SONGS, HASH)).toString('base64')] as const,
    );
    expect(kept).toBe(true);

    const plays = async () => {
        await touchPage(page);
        await expect.poll(() => said(page, 'length'), { timeout: 15_000 }).toBeCloseTo((8 * 60) / 124, 3);
        await askEngine(page, 'fire deck.press');
        await expect.poll(() => said(page, 'playing')).toBe(1);
        expect(await said(page, 'rate')).toBeCloseTo(128, 3);
        await expect.poll(() => loudness(page)).toBeGreaterThan(0.01);
        await askEngine(page, 'fire deck.press');
        await expect.poll(() => loudness(page)).toBeLessThan(0.0001);
    };
    await plays();
    const [found, bands] = await askEngine(page, `wave ${HASH}`);
    expect(found).toMatch(new RegExp(`^wave ${HASH} frames=170710 rate=44100 channels=1 bpm=(124|123\\.999\\d*) first=0 sure=`));
    expect(bands).toMatch(/^bands 0 /);

    await editsSaved(page);
    await page.reload();
    await expect(node(page, 'deck')).toBeVisible({ timeout: 30_000 });
    await plays();
});
