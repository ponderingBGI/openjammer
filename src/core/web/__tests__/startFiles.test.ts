/** The script in the page's head asks for the engine's files exactly on a page that runs its own engine, and each answer is taken once. */

import { runInNewContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageEngine } from '../../coreSwitch';
import { ASK, ASK_EARLY, askedEarly } from '../startFiles';

const run = (window: object, search: string, fetch: (url: string) => Promise<unknown>) =>
    runInNewContext(ASK_EARLY, { window, location: { search, href: `https://oj.example/${search}` }, fetch, URL, URLSearchParams });

afterEach(() => {
    vi.unstubAllGlobals();
    delete (globalThis as { __ojAsked?: unknown }).__ojAsked;
});

describe('the engine’s files, asked for early', () => {
    it('asks where the page runs its own engine, and nowhere else', () => {
        for (const search of ['', '?core=web', '?core=1&engine=127.0.0.1:1', '?core=1&desktop=1', '?core=0', '?chrome=0']) {
            for (const desktopApp of [false, true]) {
                const asked: string[] = [];
                run(desktopApp ? { __TAURI_INTERNALS__: {} } : {}, search, async (url) => void asked.push(url));
                const wanted = pageEngine({ search }, { desktopApp }) === 'web' ? ['index.json', 'oj_web.wasm', 'kinds.pack'].map((f) => `https://oj.example/core-web/${f}`) : [];
                expect(asked, `${search} ${desktopApp}`).toEqual(wanted);
            }
        }
    });

    it('gives each answer once, and asks again after one that failed', async () => {
        const later = vi.fn(async () => 'asked now');
        vi.stubGlobal('fetch', later);
        const [index, pack] = ['https://oj.example/core-web/index.json', 'https://oj.example/core-web/kinds.pack'];
        run(globalThis, '', async (url) => {
            if (url === pack) throw new Error('no network yet');
            return 'asked early';
        });
        expect(await askedEarly(index)).toBe('asked early');
        expect(await askedEarly(index)).toBe('asked now');
        expect(await askedEarly(pack)).toBe('asked now');
        expect(later).toHaveBeenCalledWith(pack, ASK);
    });
});
