import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

/**
 * A song of many tracks, built in a page on its own engine (`?core=web`), as
 * the arrangement builds it: each track is one edit of eleven ops, four nodes
 * and seven wires (`trackPatchLines` in `src/core/coreSong.ts`). Each edit
 * once cost the whole patch several times over, on the audio thread and on
 * the main thread: 40 tracks took over 20 s in a production build, 100 did
 * not finish in minutes. The bound is generous; it is there to catch that.
 */

const STAGED = join(import.meta.dirname, '..', 'public', 'core-web', 'index.json');
test.skip(!existsSync(STAGED), 'the engine for a page is not staged: run `bun run build:core-web`');

interface Session {
    edit(lines: string[]): Promise<{ ok: boolean; reasons: string[] }>;
    request(line: string): Promise<{ ok: boolean; lines: { head: string; rest: string }[] }>;
}

const TRACKS = 40;

test('forty tracks are built in a page in seconds, and the canvas shows them after', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/?core=web');
    await expect(page.locator('[data-canvas-node-root="out"]')).toBeVisible({ timeout: 30_000 });
    // The sound runs while the song is built.
    await page.locator('body').click({ position: { x: 700, y: 700 } });
    const surfaces = page.getByRole('tablist', { name: 'Editing surface' });
    await surfaces.getByRole('tab', { name: /Arrangement/ }).click();
    await expect(page.locator('[data-surface-root="arrangement"]')).toBeVisible();

    const took = await page.evaluate(async (tracks) => {
        const session = (window as unknown as { __ojCore: { session: Session } }).__ojCore.session;
        const first = await session.edit(['node transport ctl.transport autoplay=0']);
        if (!first.ok) throw new Error(first.reasons.join('; '));
        const started = performance.now();
        for (let i = 0; i < tracks; i++) {
            const id = `t${i}`;
            const made = await session.edit([
                `node ${id} timeline.track`,
                `node ${id}-voice audio.poly`,
                `node ${id}-pan audio.pan`,
                `node ${id}-out audio.out`,
                `wire transport.beat -> ${id}.clock`,
                `wire ${id}.notes -> ${id}-voice.notes`,
                `wire ${id}-voice.audio -> ${id}-pan.audio`,
                `wire ${id}-pan.audio -> ${id}-out.audio`,
                `wire ${id}.gain -> ${id}-out.volume`,
                `wire ${id}.muted -> ${id}-out.mute`,
                `wire ${id}.pan -> ${id}-pan.pan`,
            ]);
            if (!made.ok) throw new Error(made.reasons.join('; '));
        }
        return performance.now() - started;
    }, TRACKS);
    test.info().annotations.push({ type: 'took', description: `${TRACKS} tracks in ${Math.round(took)} ms` });
    expect(took).toBeLessThan(12_000);

    const patch = await page.evaluate(async () => {
        const session = (window as unknown as { __ojCore: { session: Session } }).__ojCore.session;
        return (await session.request('patch')).lines.map((line) => `${line.head} ${line.rest}`);
    });
    expect(patch.filter((line) => line.includes(' timeline.track')).length).toBe(TRACKS);

    // The canvas was out of sight while the song was built: shown again, it has every node.
    await surfaces.getByRole('tab', { name: /Canvas/ }).click();
    await expect(page.locator(`[data-canvas-node-root="t${TRACKS - 1}-out"]`)).toBeAttached({ timeout: 20_000 });
    await expect(page.locator('[data-canvas-node-root]')).toHaveCount(5 + 1 + TRACKS * 4);
    expect(errors).toEqual([]);
});
