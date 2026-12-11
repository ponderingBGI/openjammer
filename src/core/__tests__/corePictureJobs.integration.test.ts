/**
 * The Picture card on an engine that runs jobs beside the patch, end to end:
 * the real card (`CorePictureCard`) on a real `oj serve --ws`, with a
 * stand-in generator whose worker is a few lines of Python
 * (`pictureWorkerStandIn.ts`), allowed in the test's own HOME. Nothing
 * reaches outside.
 *
 * Make, the worker's words in the pill, Stop (`cancel <node>`), the last
 * picture kept with no failure, the engine answering after; and a job queued
 * behind another of its kind, said in one word and taken out of the line.
 *
 * Needs the `oj` binary (`cd core && cargo build -p oj`) and `python3`.
 * Without the binary this file skips, and says so.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement, useMemo } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { jobsOf, type JobNews } from '../coreJobs';
import { generatorOf } from '../corePictures';
import { useCoreRuntime } from '../coreRuntime';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { CoreValueHub } from '../coreValues';
import { CORE_PLUGIN_PREFIX, genericDefinition } from '../projection';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import { STAND_IN_KIND, writeStandInKind } from './pictureWorkerStandIn';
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

describe.skipIf(SKIP)('the Picture card on an engine that says its jobs', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let engineLog = '';
    let page: CoreSession;
    let binding: CoreGraphBinding;
    const news: string[] = [];
    const notices: CoreNotice[] = [];

    /** The card of a node as the canvas draws it, kept current from the graph. */
    function Card({ id }: { id: string }) {
        const node = useGraphStore((state) => state.nodes.get(id));
        const kind = page.kinds.get(STAND_IN_KIND)!;
        const manifest = useMemo(() => manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind)), [kind]);
        return node ? createElement(CorePictureCard, { node, kind, generator: generatorOf(kind)!, manifest }) : null;
    }

    const root = (id: string) => document.querySelector<HTMLElement>(`[data-picture-card="${id}"]`);
    const pill = (id: string) => root(id)?.querySelector<HTMLElement>('[data-picture-busy]') ?? null;
    const pixels = async (port: string) => (await page.request(`pixels ${port} 8`)).lines.find((line) => line.head === 'pixels')?.rest;

    beforeAll(async () => {
        // The engine's news updates the card between the test's own steps: `until` waits for them.
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-picture-jobs-'));
        const home = join(dir, 'home');
        mkdirSync(home);
        writeStandInKind(dir);
        patchFile = join(dir, 'jobs.oj');
        writeFileSync(patchFile, `node gen ${STAND_IN_KIND} prompt="a boat" pause=0.2\n`);
        const env = engineEnv({ HOME: home });
        delete env.OJ_GRANTS;
        delete env.OJ_STORE;
        delete env.OJ_KINDS;
        const granted = spawnSync(OJ!, ['grant', STAND_IN_KIND, patchFile], { cwd: dir, env, input: 'y\n', encoding: 'utf8' });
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
        page.on('job', (node: string, heard: JobNews) => news.push(`${node} ${heard.what}${heard.what === 'progress' && heard.word ? ` ${heard.word}` : ''}`));
        binding = attachCoreGraph(page);
        binding.onNotice((notice) => notices.push(notice));
        useHistoryStore.getState().clear();
        await page.connect();
        await binding.idle();
        useCoreRuntime.setState({ binding, hub: new CoreValueHub(page, (flush) => flush()), status: 'live' });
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

    it('makes, says the worker\'s words, stops on Stop, keeps the last picture, and the engine still answers', async () => {
        render(createElement(Card, { id: 'gen' }));
        // The engine says its jobs: the card knows it from `jobs`.
        await until('the engine known to say its jobs', () => jobsOf(page).live === true);
        // The first picture, made when the patch was opened.
        await until('the first picture', () => root('gen')?.dataset.pictureState === 'done' && screen.queryByRole('img'));
        const before = await pixels('gen.picture');
        expect(before).toMatch(/^gen\.picture 8x\d /);

        // Make: the words, then the job runs beside the patch.
        notices.length = 0;
        news.length = 0;
        fireEvent.change(screen.getByRole('textbox', { name: 'gen prompt' }), { target: { value: 'a harbour, slowly' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        const word = await until('a word of the worker in the pill', () => pill('gen')?.querySelector('[data-picture-word]')?.textContent);
        expect(['starting', 'asking', 'making', 'fetching']).toContain(word);
        await until('the worker\'s "making"', () => pill('gen')?.querySelector('[data-picture-word]')?.textContent === 'making');
        expect(news).toContain('gen started');
        // One pill: the word and the seconds.
        expect(root('gen')!.querySelectorAll('[data-picture-busy]')).toHaveLength(1);
        expect(pill('gen')!.textContent).toMatch(/^making\d+ s/);
        // The engine plays on while the job runs: it answers at once.
        const asked = performance.now();
        expect((await page.request('jobs')).lines).toEqual([expect.objectContaining({ head: 'running', rest: expect.stringMatching(/^gen 0\.500 making$/) })]);
        expect(performance.now() - asked).toBeLessThan(1000);

        // Make is Stop now: it stops the job.
        const stop = screen.getByRole('button', { name: 'Stop' });
        fireEvent.click(stop);
        await until('the job stopped', () => news.includes('gen stopped'));
        await until('Make again', () => screen.queryByRole('button', { name: 'Make' }));
        expect(pill('gen')).toBeNull();
        // The last picture stays, with no failure.
        expect(root('gen')!.dataset.pictureState).toBe('done');
        expect(screen.getByRole('img')).toBeTruthy();
        expect(root('gen')!.querySelector('[data-picture-failure]')).toBeNull();
        expect(await pixels('gen.picture')).toBe(before);
        expect(notices.filter((notice) => notice.level === 'failed')).toEqual([]);

        // The engine still answers: nothing to cancel is refused, and never ends it.
        const nothing = await page.request('cancel gen');
        expect(nothing.ok).toBe(false);
        expect(nothing.reasons.join(' ')).toContain("node 'gen' has no job running");
        const bare = await page.request('cancel');
        expect(bare.ok).toBe(false);
        expect((await page.request('jobs')).ok).toBe(true);
        expect(page.status).toBe('live');
        // The words stay as they were made: Make with them would ask again.
        expect(page.patch.nodes.get('gen')!.sets.get('prompt')).toBe('"a harbour, slowly"');
    }, 90_000);

    it('says Queued while the job waits behind another of its kind, and Stop takes it out of the line', async () => {
        render(createElement(Card, { id: 'gen' }));
        await until('the engine known to say its jobs', () => jobsOf(page).live === true);
        // Another client's node of the same kind takes the worker first.
        expect((await page.request(`node other ${STAND_IN_KIND} prompt="a kite, slowly"`)).ok).toBe(true);
        await until('the other job runs', () => jobsOf(page).get('other')?.phase === 'running');
        news.length = 0;
        fireEvent.change(screen.getByRole('textbox', { name: 'gen prompt' }), { target: { value: 'a lighthouse' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('Queued in the pill', () => pill('gen')?.textContent === 'Queued');
        expect(news).toContain('gen waiting');
        expect(news).not.toContain('gen started');
        fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
        await until('out of the line', () => news.includes('gen stopped'));
        await until('Make again', () => screen.queryByRole('button', { name: 'Make' }));
        // The other job runs on; it is the other client's to stop.
        expect(jobsOf(page).get('other')?.phase).toBe('running');
        expect((await page.request('cancel other')).ok).toBe(true);
        await until('the other stopped', () => news.includes('other stopped'));
        expect(root('gen')!.querySelector('[data-picture-failure]')).toBeNull();
    }, 90_000);
});
