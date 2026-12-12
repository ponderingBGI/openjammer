/**
 * Studio on a real `oj serve --ws`, end to end, with a stand-in generator
 * (`test.refs`, a few lines of Python, `pictureWorkerStandIn.ts`); nothing
 * reaches outside.
 *
 * On a patch with no generator, Studio's first Make adds one (the first kind
 * allowed) with the words set; a second Make makes a second take. The canvas
 * side of the same patch has both: the node and its words in the patch and in
 * the canvas's store, the two edits in the one history, and the card's strip
 * with both takes. A row of two by "how many" makes two more takes, each asked
 * when the one before is done. Going back to the first take in Studio is
 * answered from what the engine kept: `done kept`, no job.
 *
 * Needs the `oj` binary (`cd core && cargo build -p oj`) and `python3`.
 * Without the binary this file skips, and says so.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement, useMemo } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { jobsOf, type JobNews } from '../coreJobs';
import { generatorOf } from '../corePictures';
import StudioSurface from '../../components/Studio/StudioSurface';
import { useUiViewStore } from '../../store/uiViewStore';
import { useCoreRuntime } from '../coreRuntime';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { CoreValueHub } from '../coreValues';
import { CORE_PLUGIN_PREFIX, genericDefinition } from '../projection';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import { STAND_IN_REFS_KIND, writeStandInKind } from './pictureWorkerStandIn';
import './kindsRun';

const SKIP = skipWithoutOj();
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until<T>(what: string, read: () => T | undefined | null | false, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== null && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await act(() => wait(20));
    }
}

describe.skipIf(SKIP)('Studio on a real engine', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let engineLog = '';
    let page: CoreSession;
    let binding: CoreGraphBinding;
    const news: string[] = [];

    function Card({ id }: { id: string }) {
        const node = useGraphStore((state) => state.nodes.get(id));
        const kind = page.kinds.get(STAND_IN_REFS_KIND)!;
        const manifest = useMemo(() => manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind)), [kind]);
        return node ? createElement(CorePictureCard, { node, kind, generator: generatorOf(kind)!, manifest }) : null;
    }

    const studio = () => document.querySelector<HTMLElement>('.studio [data-studio-state]');
    const field = () => document.querySelector<HTMLTextAreaElement>('[data-studio-prompt]')!;
    const sheet = () => [...document.querySelectorAll<HTMLElement>('[data-takes-layout="sheet"] [data-take]')];
    const enter = (words: string) => {
        fireEvent.change(field(), { target: { value: words } });
        fireEvent.keyDown(field(), { key: 'Enter' });
    };

    beforeAll(async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-studio-'));
        const home = join(dir, 'home');
        mkdirSync(home);
        writeStandInKind(dir, true);
        patchFile = join(dir, 'studio.oj');
        // No generator yet: Studio's first Make adds it.
        writeFileSync(patchFile, 'node lfo ctl.lfo\n');
        const env = engineEnv({ HOME: home });
        delete env.OJ_GRANTS;
        delete env.OJ_STORE;
        delete env.OJ_KINDS;
        const granted = spawnSync(OJ!, ['grant', STAND_IN_REFS_KIND, patchFile], { cwd: dir, env, input: 'y\n', encoding: 'utf8' });
        expect(granted.status, `${granted.stdout}${granted.stderr}`).toBe(0);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
        engine.stdout!.on('data', (chunk) => (engineLog += String(chunk)));
        engine.stderr!.on('data', (chunk) => (engineLog += String(chunk)));
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        }, 120_000).catch((error: Error) => {
            throw new Error(`${error.message}\n${engineLog}`);
        });
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        page.on('job', (node: string, heard: JobNews) => news.push(`${node} ${heard.what}${heard.what === 'done' ? (heard.kept ? ' kept' : ' ran') : ''}`));
        binding = attachCoreGraph(page);
        useHistoryStore.getState().clear();
        await page.connect();
        await binding.idle();
        useCoreRuntime.setState({ binding, hub: new CoreValueHub(page, (flush) => flush()), status: 'live' });
        useUiViewStore.setState({ surface: 'studio', studioNodeId: null, studioPick: 0, studioKind: null });
    }, 180_000);

    afterEach(() => cleanup());

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        page?.close();
        binding?.detach();
        engine?.kill();
        useCoreRuntime.setState({ binding: null, hub: null, status: 'idle' });
        _resetCoreModeForTests(undefined);
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('makes two takes in Studio, both on the canvas side of the same patch; a row of two; back to the first with no job', async () => {
        render(createElement(StudioSurface, { active: true, visible: true }));
        await until('Studio', () => studio()?.dataset.studioState === 'empty');
        await until('the engine known to say its jobs', () => jobsOf(page).live === true);
        expect(page.patch.nodes.size).toBe(1);

        // The first Make adds the generator, with the words.
        enter('a red boat');
        await until('the generator added', () => [...page.patch.nodes].find(([, node]) => node.kind === STAND_IN_REFS_KIND)?.[0]);
        const gen = [...page.patch.nodes].find(([, node]) => node.kind === STAND_IN_REFS_KIND)![0];
        expect(page.patch.nodes.get(gen)!.sets.get('prompt')).toBe('"a red boat"');
        // The place is its own line of the same edit, and can be heard a moment after the node.
        await until('the generator placed', () => page.layout.nodes.get(gen)?.kind === 'place');
        await until('the first take', () => news.includes(`${gen} done ran`), 60_000);
        await until('the first take in the sheet', () => sheet().length === 1, 30_000);
        await until('Studio done', () => studio()?.dataset.studioState === 'done');

        // The second Make, other words.
        news.length = 0;
        enter('a green boat');
        await until('the second take', () => news.includes(`${gen} done ran`), 60_000);
        await until('both in the sheet', () => sheet().length === 2, 30_000);

        // The canvas side of the same patch: the node and its words, the history, the card's strip.
        expect(page.patch.nodes.get(gen)!.sets.get('prompt')).toBe('"a green boat"');
        expect((useGraphStore.getState().nodes.get(gen)?.data as Record<string, unknown>).prompt).toBe('a green boat');
        expect(useHistoryStore.getState().entries.map((entry) => entry.label)).toEqual(['Add a generator', 'Make picture']);
        render(createElement(Card, { id: gen }));
        await until('both takes on the card', () => document.querySelectorAll(`[data-picture-card="${gen}"] [data-take]`).length === 2, 30_000);

        // A row of two: each next take asked when the one before is done.
        const count = await until('how many', () => document.querySelector<HTMLElement>('[data-studio-count]'));
        fireEvent.click(count);
        expect(document.querySelector<HTMLElement>('[data-studio-count]')!.dataset.studioCount).toBe('2');
        news.length = 0;
        fireEvent.click(document.querySelector<HTMLElement>('.studio [data-picture-make]')!);
        await until('two more takes', () => news.filter((line) => line === `${gen} done ran`).length === 2, 90_000);
        await until('four in the sheet', () => sheet().length === 4, 30_000);
        await until('the row over', () => !document.querySelector('[data-take-state="coming"]') && studio()?.dataset.studioState === 'done', 30_000);
        expect(Number(page.patch.nodes.get(gen)!.sets.get('take'))).toBe(3);
        expect(news.filter((line) => line === `${gen} started`)).toHaveLength(2);

        // Back to the red boat, from Studio: the kept result answers, no job runs.
        await wait(300);
        news.length = 0;
        const red = sheet().find((option) => option.getAttribute('aria-label')?.endsWith('a red boat'))!;
        fireEvent.click(red);
        await until('the kept take', () => news.includes(`${gen} done kept`), 30_000);
        await wait(300);
        expect(news).not.toContain(`${gen} started`);
        expect(news).not.toContain(`${gen} done ran`);
        expect(page.patch.nodes.get(gen)!.sets.get('prompt')).toBe('"a red boat"');
        await until('the words in the field', () => field().value === 'a red boat');
        await until('the ring on it', () => sheet().find((option) => option.getAttribute('aria-label')?.endsWith('a red boat'))?.dataset.takeState === 'shown');

        // A row of two whose Make is answered from what was kept (the green boat at this take): that take is
        // done at once, counted once, and the second is made; the row ends.
        await wait(300);
        news.length = 0;
        const take = Number(page.patch.nodes.get(gen)!.sets.get('take') ?? 0);
        enter('a green boat');
        await until('the kept first take', () => news.includes(`${gen} done kept`), 30_000);
        await until('the second take', () => news.includes(`${gen} done ran`), 60_000);
        await until('the row over', () => !document.querySelector('[data-take-state="coming"]') && studio()?.dataset.studioState === 'done', 30_000);
        await wait(500);
        expect(news.filter((line) => line === `${gen} started`)).toHaveLength(1);
        expect(news.filter((line) => line === `${gen} done ran`)).toHaveLength(1);
        expect(Number(page.patch.nodes.get(gen)!.sets.get('take'))).not.toBe(take);
        await until('five in the sheet', () => sheet().length === 5, 30_000);
    }, 300_000);
});
