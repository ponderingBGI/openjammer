/**
 * The Picture card on an engine that runs jobs beside the patch, end to end:
 * the real card (`CorePictureCard`) on a real `oj serve --ws`, with a
 * stand-in generator whose worker is a few lines of Python
 * (`pictureWorkerStandIn.ts`), allowed in the test's own HOME. Nothing
 * reaches outside.
 *
 * Make, the worker's words in the pill, Stop (`cancel <node>`), the last
 * picture kept with no failure, the engine answering after; and a job queued
 * behind another of its kind, said in one word and taken out of the line;
 * typing, undo and a change upstream run nothing, Make runs one job; and
 * going back to a take no kept result answers waits for a press, stops
 * nothing, and undoes its own step.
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
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { NodeShell } from '@openjammer/oj-ui';
import { CoreFace, CoreMakeDownstream } from '../../components/Nodes/CoreFace';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { jobsOf, type JobNews } from '../coreJobs';
import { fetchTakes, filesHere, goBackToTake } from '../corePhotos';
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

    /** The face of an ordinary node (a text node) as the canvas draws it: in its shell, the small Make in the header. */
    function Face({ id }: { id: string }) {
        const node = useGraphStore((state) => state.nodes.get(id));
        const kind = page.kinds.get(page.patch.nodes.get(id)?.kind ?? '');
        const manifest = useMemo(() => (kind ? manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind)) : null), [kind]);
        return node && kind && manifest
            ? createElement(NodeShell, { title: id, headerAction: createElement(CoreMakeDownstream, { nodeId: id }), children: createElement(CoreFace, { node, manifest, kind }) })
            : null;
    }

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
        page.on('job', (node: string, heard: JobNews) => news.push(`${node} ${heard.what}${heard.what === 'waiting' ? ` ${heard.waits}` : ''}${heard.what === 'progress' && heard.word ? ` ${heard.word}` : ''}${heard.what === 'done' && heard.kept ? ' kept' : ''}`));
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
        // Its kind costs a run: opening the patch ran nothing, and the card rests, Make ready.
        await until('it waits for a press', () => jobsOf(page).waitsForPress('gen'));
        expect(news).not.toContain('gen started');
        expect(pill('gen')).toBeNull();
        expect(root('gen')!.querySelector('[data-picture-failure]')).toBeNull();
        // Make with the words it has: one press, the first picture.
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('the first picture', () => root('gen')?.dataset.pictureState === 'done' && screen.queryByRole('img'));
        expect(news.filter((heard) => heard === 'gen started')).toHaveLength(1);
        expect(jobsOf(page).waitsForPress('gen')).toBe(false);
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
        // Its kind costs a run: it runs once pressed.
        expect((await page.request('make other')).ok).toBe(true);
        await until('the other job runs', () => jobsOf(page).get('other')?.phase === 'running');
        news.length = 0;
        fireEvent.change(screen.getByRole('textbox', { name: 'gen prompt' }), { target: { value: 'a lighthouse' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('Queued in the pill', () => pill('gen')?.textContent === 'Queued');
        expect(news).toContain('gen waiting worker');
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

    it('runs nothing when the person types, undoes or changes the words upstream; Make runs one job', async () => {
        render(createElement(Card, { id: 'gen' }));
        await until('the engine known to say its jobs', () => jobsOf(page).live === true);
        await until('no job of its own', () => jobsOf(page).get('gen') === null && screen.queryByRole('button', { name: 'Make' }));
        const field = () => screen.getByRole('textbox', { name: 'gen prompt' });
        const started = () => news.filter((heard) => heard === 'gen started').length;

        // A first picture, to come back to.
        fireEvent.change(field(), { target: { value: 'a green field' } });
        news.length = 0;
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('the green field', () => news.includes('gen done'));
        expect(started()).toBe(1);
        await until('Make again', () => screen.queryByRole('button', { name: 'Make' }));

        // Typing sends nothing and runs nothing.
        news.length = 0;
        fireEvent.change(field(), { target: { value: 'a red kite' } });
        await act(() => wait(600));
        expect(news.filter((heard) => heard.startsWith('gen '))).toEqual([]);
        // Make: the words, then one press, one job.
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('the red kite', () => news.includes('gen done'));
        expect(started()).toBe(1);
        await until('Make again', () => screen.queryByRole('button', { name: 'Make' }));

        // An undo goes back to the green field, whose picture is kept: answered at once, no job.
        news.length = 0;
        useHistoryStore.getState().undo();
        await until('answered from the kept picture', () => news.includes('gen done kept'));
        expect(started()).toBe(0);
        expect(page.patch.nodes.get('gen')!.sets.get('prompt')).toBe('"a green field"');

        // Words from a text node upstream: wired, then changed there. Nothing runs; the card rests.
        expect((await page.request('node words text.join a="a blue sea" b=""')).ok).toBe(true);
        expect((await page.request('wire words.text -> gen.prompt')).ok).toBe(true);
        await until('it waits for a press', () => jobsOf(page).waitsForPress('gen'));
        expect((await page.request('set words.a "a grey sky"')).ok).toBe(true);
        await act(() => wait(800));
        expect(started()).toBe(0);
        expect(jobsOf(page).waitsForPress('gen')).toBe(true);
        expect(pill('gen')).toBeNull();
        expect(root('gen')!.querySelector('[data-picture-failure]')).toBeNull();
        expect(screen.getByRole('button', { name: 'Make' }).getAttribute('aria-disabled')).not.toBe('true');
        expect((await page.request('del words')).ok).toBe(true);
    }, 90_000);
    it('going back to a take no kept result answers waits for a press: nothing runs or is stopped, and the step is undone', async () => {
        render(createElement(Card, { id: 'gen' }));
        await until('the engine known to say its jobs', () => jobsOf(page).live === true);
        await until('Make ready', () => screen.queryByRole('button', { name: 'Make' }) && jobsOf(page).get('gen') === null);
        news.length = 0;
        fireEvent.change(screen.getByRole('textbox', { name: 'gen prompt' }), { target: { value: 'a white gull' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('the gull', () => news.includes('gen done'));
        await until('Make again', () => screen.queryByRole('button', { name: 'Make' }) && jobsOf(page).get('gen') === null);
        const before = page.patch.nodes.get('gen')!.sets.get('prompt');
        // A take as the strip shows one, whose result is no longer kept: its inputs would be a new, paid job.
        const [newest] = (await fetchTakes(page, 'gen', 1))!;
        const take = { ...newest!, key: 'let-go', inputs: new Map(newest!.inputs).set('prompt', '"a gull no longer kept"') };
        news.length = 0;
        const steps = useHistoryStore.getState().cursor;
        const asked = vi.spyOn(page, 'request');
        let costly = false;
        try {
            const outcome = await goBackToTake(binding, 'gen', page.kinds.get(STAND_IN_KIND), take, await filesHere(page), () => {
                costly = true;
            });
            expect(outcome).toBe('changed');
            await until('it waits for a press', () => news.includes('gen waiting press'));
            await until('the take told costly', () => costly);
            await until('the step undone, the words back', () => page.patch.nodes.get('gen')!.sets.get('prompt') === before, 30_000);
            await act(() => wait(500));
            expect(useHistoryStore.getState().cursor).toBe(steps);
            expect(news).not.toContain('gen started');
            expect(asked.mock.calls.map(([line]) => line)).not.toContain('cancel gen');
            // The words back are those the shown picture was made for: the wait is taken back, and nothing is asked.
            await until('no wait left', () => !jobsOf(page).waitsForPress('gen'));
            expect(news).not.toContain('gen started');
        } finally {
            asked.mockRestore();
        }
    }, 90_000);
    it('a prompt feeding two Pictures: typing runs nothing, Enter makes each once, typed again they rest dimmed with Make on the prompt, undo is kept and free', async () => {
        for (const line of [
            'node words text.join a="a harbour" b=""',
            `node one ${STAND_IN_KIND} pause=0.2`,
            `node two ${STAND_IN_KIND} take=2 pause=0.2`,
            'wire words.text -> one.prompt',
            'wire words.text -> two.prompt',
        ]) expect((await page.request(line)).ok).toBe(true);
        await binding.idle();
        render(createElement('div', null, createElement(Face, { id: 'words' }), createElement(Card, { id: 'one' }), createElement(Card, { id: 'two' })));
        await until('the engine known to say its jobs', () => jobsOf(page).live === true);
        await until('both wait for a press', () => jobsOf(page).waitsForPress('one') && jobsOf(page).waitsForPress('two')).catch(async (error: Error) => {
            throw new Error(`${error.message}: ${JSON.stringify({ news, held: [...jobsOf(page).heldNodes()], jobs: (await page.request("jobs")).lines })}`);
        });
        const asked = vi.spyOn(page, 'request');
        const presses = () => asked.mock.calls.filter(([line]) => line.startsWith('make ')).map(([line]) => line);
        const started = (node: string) => news.filter((heard) => heard === `${node} started`).length;
        const behind = (node: string) => root(node)?.querySelector('[data-behind]') ?? null;
        const field = () => screen.getByRole('textbox', { name: 'words a' });
        try {
            // Typing: nothing is pressed, nothing runs.
            news.length = 0;
            fireEvent.change(field(), { target: { value: 'a lighthouse' } });
            await act(() => wait(600));
            expect(presses()).toEqual([]);
            expect(news.filter((heard) => heard.endsWith(' started'))).toEqual([]);

            // Enter: the words, then one press at the prompt; each Picture is made once.
            fireEvent.keyDown(field(), { key: 'Enter' });
            await until('both made', () => news.includes('one done') && news.includes('two done'));
            // For the edit right before it: made only if the engine took that edit.
            expect(presses()).toEqual(['make words if-ok']);
            expect([started('one'), started('two')]).toEqual([1, 1]);
            expect(page.patch.nodes.get('words')!.sets.get('a')).toBe('"a lighthouse"');
            await until('full strength', () => !behind('one') && !behind('two'));
            expect(document.querySelector('[data-core-make="words"]')).toBeNull();

            // Typed again and left: saved, not made. The pictures rest dimmed, Make shows on the prompt.
            news.length = 0;
            fireEvent.change(field(), { target: { value: 'a tower' } });
            fireEvent.blur(field());
            await until('both wait for a press', () => news.includes('one waiting press') && news.includes('two waiting press'));
            await until('dimmed', () => behind('one') && behind('two'));
            await until('Make on the prompt', () => document.querySelector('[data-core-make="words"]'));
            expect(presses()).toEqual(['make words if-ok']);
            expect(news.filter((heard) => heard.endsWith(' started'))).toEqual([]);

            // Undo: back to the words they were made for. The wait is taken back, free; no Make, full strength.
            useHistoryStore.getState().undo();
            await until('the waits taken back', () => news.includes('one stopped') && news.includes('two stopped'));
            await until('full strength again', () => !behind('one') && !behind('two'));
            await until('no Make on the prompt', () => !document.querySelector('[data-core-make="words"]'));

            // Redo, then the Make on the prompt: both made for the tower, once each.
            useHistoryStore.getState().redo();
            const make = await until('Make on the prompt', () => screen.queryByRole('button', { name: 'words: Make' }));
            news.length = 0;
            fireEvent.click(make);
            await until('both made for the tower', () => news.includes('one done') && news.includes('two done'));
            expect([started('one'), started('two')]).toEqual([1, 1]);
            expect(presses()).toEqual(['make words if-ok', 'make words']);

            // Undo to the lighthouse, made before: answered from what was kept, at once, free.
            news.length = 0;
            useHistoryStore.getState().undo();
            const entries = useHistoryStore.getState().entries.map((entry) => entry.label);
            await until('both kept', () => news.includes('one done kept') && news.includes('two done kept')).catch((error: Error) => {
                throw new Error(`${error.message}: ${JSON.stringify({ news, entries, a: page.patch.nodes.get('words')?.sets.get('a') })}`);
            });
            expect(news.filter((heard) => heard.endsWith(' started'))).toEqual([]);
            expect(page.patch.nodes.get('words')!.sets.get('a')).toBe('"a lighthouse"');
            await until('full strength', () => !behind('one') && !behind('two'));
            expect(document.querySelector('[data-core-make="words"]')).toBeNull();
            expect(presses()).toEqual(['make words if-ok', 'make words']);
        } finally {
            asked.mockRestore();
            for (const node of ['one', 'two', 'words']) await page.request(`del ${node}`);
        }
    }, 90_000);
});
