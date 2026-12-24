import { expect, test } from './helpers/coreTest';
import { bootCore } from './journeys/coreSupport';

/** A sound is called by its name wherever it is shown. Its address in the patch, `blob:` and 64 letters, is for no reader. */

type Core = { __ojCore: { session: {
    kinds: Map<string, { in: Array<{ name: string; type: string }> }>;
    edit(lines: string[]): Promise<{ ok: boolean; reasons?: string[] }>;
} } };
const HASH = '5a'.repeat(32);

test('no card that holds a file shows its address, open or closed', async ({ page }) => {
    await bootCore(page, { project: 'example' });
    const made = await page.evaluate(async (hash) => {
        const { session } = (window as unknown as Core).__ojCore;
        const all = [...session.kinds].flatMap(([kind, { in: inputs }]) => {
            const files = inputs.filter(({ type }) => type === 'bytes').map(({ name }) => `${name}=blob:${hash}:Vocal_chop.wav`);
            return files.length ? [`${kind} ${files.join(' ')}`] : [];
        });
        const said = await session.edit(all.flatMap((node, i) => [`node held${i} ${node}`, `layout node held${i} place x=${400 + (i % 4) * 420} y=${400 + Math.floor(i / 4) * 420}`]));
        return { ok: said.ok, count: all.length, sampler: all.findIndex((node) => node.startsWith('audio.sampler ')) };
    }, HASH);
    expect(made.ok).toBe(true);
    expect(made.count).toBeGreaterThan(5);
    await expect(page.locator('[data-canvas-node-root^="held"]')).toHaveCount(made.count);
    const shown = () => page.evaluate((hash) => [...document.querySelectorAll('.node-canvas *')].flatMap((element) => [
        ...[...element.attributes].map(({ value }) => value),
        ...[...element.childNodes].map((child) => (child.nodeType === Node.TEXT_NODE ? child.textContent! : '')),
    ]).filter((text) => text.includes(hash.slice(0, 8))), HASH);
    await expect(page.getByText('Vocal_chop.wav').first()).toBeAttached();
    await expect.poll(shown).toEqual([]);

    const sampler = page.locator(`[data-canvas-node-root="held${made.sampler}"]`);
    await sampler.locator('.oj-node__header').dispatchEvent('mousedown', { button: 0 });
    await sampler.locator('.oj-node__header').dispatchEvent('mouseup', { button: 0 });
    await sampler.locator('.oj-node__header').dispatchEvent('click', { button: 0 });
    await expect(sampler.locator('[data-sampler-zone="2"] .oj-hint-desc').first()).toHaveText('Vocal_chop.wav');
    expect(await shown()).toEqual([]);
});
