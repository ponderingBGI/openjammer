import { expect, test as base } from '@playwright/test';

/**
 * `test` for the specs on a real engine (`e2e/core-*.spec.ts`): a test fails
 * when the page said that a kind cannot run here. An engine that cannot build
 * a kind (no compiler it can reach, no module built ahead of time) still
 * serves what it can, and the page reports it as a `[core] problem` on its
 * console; without this, most checks would pass on a patch whose kinds never
 * ran.
 */
export const test = base.extend<{ kindsRun: void }>({
    kindsRun: [
        async ({ page }, use) => {
            // Nobody new: no hand comes by itself while a test waits (`core-first-time.spec.ts` has it come).
            await page.addInitScript(() => { if (!sessionStorage.getItem('somebody-new')) localStorage.setItem('openjammer:shown-once', 'play inside add'); });
            const said: string[] = [];
            page.on('console', (message) => {
                const text = message.text();
                if (text.includes('cannot run here')) said.push(text);
            });
            await use();
            expect(said, 'the page said that a kind cannot run here: every kind a test uses must run').toEqual([]);
        },
        { auto: true },
    ],
});

export { expect };
