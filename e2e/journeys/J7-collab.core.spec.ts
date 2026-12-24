import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { activateCore, askEngine, needsPageCore } from './coreSupport';

/**
 * J7 on the new core, in a page: two people, each in a browser context of
 * their own, each on the engine in their page. Each page plays and keeps
 * its own project. Linking the two pages, so that an edit made in one
 * reaches the other, is what a page cannot do yet (docs/browser-core.md:
 * "linking with an engine on another computer" is out of reach), so the
 * journey runs up to there and the rest is `test.fixme`.
 */
needsPageCore();

async function newAppContext(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
    // The suite's own server, wherever the config put it.
    const context = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    return { context, page: await context.newPage() };
}

type Session = { edit(lines: string[]): Promise<{ ok: boolean }> };
const addNode = (page: Page, id: string) =>
    page.evaluate((id) => (window as unknown as { __ojCore: { session: Session } }).__ojCore.session.edit([`node ${id} audio.reverb`, `layout node ${id} place x=120 y=120`]).then((a) => a.ok), id);
const hasNode = async (page: Page, id: string) => (await askEngine(page, 'patch')).some((line) => line.startsWith(`is node ${id} `));

test('@journey @collab J7 Collab on the core — two people each play the patch on the engine in their own page', async ({ browser }) => {
    const a = await newAppContext(browser);
    const b = await newAppContext(browser);
    try {
        await Promise.all([activateCore(a.page), activateCore(b.page)]);
        // Each page runs its own engine: an edit is taken there, and kept to that page.
        expect(await addNode(a.page, 'shared')).toBe(true);
        await expect.poll(() => hasNode(a.page, 'shared')).toBe(true);
        expect(await hasNode(b.page, 'shared')).toBe(false);
        // Each knows who it is.
        for (const page of [a.page, b.page]) {
            await page.getByRole('button', { name: /^Share\b/ }).click();
            await expect(page.getByRole('region', { name: 'Share' })).toContainText('you');
        }
    } finally {
        await Promise.all([a.context.close(), b.context.close()]);
    }
});

test('@journey @collab J7 Collab on the core — an edit converges between two linked pages', async ({ browser }) => {
    test.fixme(true, 'Product gap: the engine in a page links with no other page or computer (no remote link, presence or sync in a page)');
    const a = await newAppContext(browser);
    const b = await newAppContext(browser);
    try {
        await Promise.all([activateCore(a.page), activateCore(b.page)]);
        // The flow a served engine offers in Share ▸ Another computer: invite, answer, link.
        await a.page.getByRole('button', { name: /^Share\b/ }).click();
        const shareA = a.page.getByRole('region', { name: 'Another computer' });
        await shareA.getByRole('button', { name: 'Invite' }).click();
        const invitation = await shareA.getByRole('textbox', { name: '1 · Send' }).inputValue();
        await b.page.getByRole('button', { name: /^Share\b/ }).click();
        const shareB = b.page.getByRole('region', { name: 'Another computer' });
        await shareB.getByRole('button', { name: 'Join' }).click();
        await shareB.getByPlaceholder('oj-invite-1…').fill(invitation);
        await shareB.getByRole('button', { name: 'Answer' }).click();
        const answer = await shareB.getByRole('textbox', { name: 'Send back' }).inputValue();
        await shareA.getByPlaceholder('oj-answer-1…').fill(answer);
        await shareA.getByRole('button', { name: 'Link' }).click();
        await expect(shareA).toContainText('Linked');

        expect(await addNode(a.page, 'shared')).toBe(true);
        await expect.poll(() => hasNode(b.page, 'shared'), { timeout: 15_000, message: 'an edit in page A never reached page B' }).toBe(true);
    } finally {
        await Promise.all([a.context.close(), b.context.close()]);
    }
});
