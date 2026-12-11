/**
 * References and takes on a real `oj serve --ws`, end to end, with the real
 * card (`CorePictureCard`) and a stand-in generator that takes two reference
 * pictures (`test.refs`, a few lines of Python, `pictureWorkerStandIn.ts`).
 * Nothing reaches outside.
 *
 * A PNG dropped (as bytes) fills a slot and is wired, as ONE step of undo; a
 * file the engine cannot read leaves nothing wired; Make, then Make again
 * with other words, and the strip shows both; the first one clicked is
 * answered from what the engine kept (`job gen done kept`, no `started`)
 * and the field shows its words; a take dragged out is kept as a PNG
 * (`results keep`) and becomes a Photo node that reads it.
 *
 * Needs the `oj` binary (`cd core && cargo build -p oj`) and `python3`.
 * Without the binary this file skips, and says so.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createElement, useMemo } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CorePictureCard } from '../../components/Nodes/CorePictureCard';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { jobsOf, type JobNews } from '../coreJobs';
import { generatorOf } from '../corePictures';
import { dropTakeOnCanvas, fetchTakes, filesHere, goBackToTake } from '../corePhotos';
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

/** A small PNG of a gradient with a square in it, made here. */
function png(width: number, height: number): Uint8Array {
    const crcTable = Array.from({ length: 256 }, (_, n) => {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        return c >>> 0;
    });
    const crc = (bytes: Uint8Array) => {
        let c = 0xffffffff;
        for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
        return (c ^ 0xffffffff) >>> 0;
    };
    const chunk = (type: string, data: Uint8Array) => {
        const out = new Uint8Array(12 + data.length);
        const view = new DataView(out.buffer);
        view.setUint32(0, data.length);
        out.set(new TextEncoder().encode(type), 4);
        out.set(data, 8);
        view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
        return out;
    };
    const header = new Uint8Array(13);
    new DataView(header.buffer).setUint32(0, width);
    new DataView(header.buffer).setUint32(4, height);
    header.set([8, 2, 0, 0, 0], 8);
    const rows = new Uint8Array(height * (1 + width * 3));
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const at = y * (1 + width * 3) + 1 + x * 3;
            const square = x > width / 4 && x < width / 2 && y > height / 4 && y < height / 2;
            rows.set(square ? [230, 60, 40] : [(x * 255) / width, (y * 255) / height, 140], at);
        }
    }
    const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(rows)), chunk('IEND', new Uint8Array())];
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
}

describe.skipIf(SKIP)('references and takes on a real engine', () => {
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

    const root = () => document.querySelector<HTMLElement>('[data-picture-card="gen"]');
    const slot = (port: string) => document.querySelector<HTMLElement>(`[data-picture-slot="${port}"]`);
    const pixels = async (ref: string) => (await page.request(`pixels ${ref} 8`)).lines.find((line) => line.head === 'pixels')?.rest ?? '';
    const drop = (bytes: Uint8Array, name: string) => fireEvent.drop(root()!, { dataTransfer: { types: ['Files'], files: [new File([bytes as BlobPart], name, { type: 'image/png' })], getData: () => '' } });

    beforeAll(async () => {
        (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-picture-refs-'));
        const home = join(dir, 'home');
        mkdirSync(home);
        writeStandInKind(dir, true);
        patchFile = join(dir, 'refs.oj');
        writeFileSync(patchFile, `node gen ${STAND_IN_REFS_KIND} prompt="a boat" pause=0.2\n`);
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
        page.on('job', (node: string, heard: JobNews) => news.push(`${node} ${heard.what}${heard.what === 'waiting' ? ` ${heard.waits}` : ''}${heard.what === 'done' ? (heard.kept ? ' kept' : ' ran') : ''}`));
        binding = attachCoreGraph(page);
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

    it('a dropped PNG fills a slot and is wired, as one step of undo; a file that cannot be read wires nothing', async () => {
        render(createElement(Card, { id: 'gen' }));
        await until('the engine known to say its jobs', () => jobsOf(page).live === true);
        // Every worker's job waits for a press, this one's too (it says no `costs`).
        await until('gen waits for a press', () => jobsOf(page).waitsForPress('gen'));
        await page.request('make gen');
        await until('the first picture', () => root()?.dataset.pictureState === 'done');
        const steps = useHistoryStore.getState().entries.length;
        await until('the first job told done', () => news.includes('gen done ran'));
        news.length = 0;

        drop(png(48, 32), 'harbour.png');
        await until('the slot being read', () => slot('image')?.dataset.slotState === 'reading');
        await until('the slot filled', () => slot('image')?.dataset.slotState === 'filled', 60_000);
        expect(page.patch.nodes.get('gen_ref')?.kind).toBe('picture.file');
        expect(page.patch.nodes.get('gen_ref')!.sets.get('file')).toMatch(/^blob:[0-9a-f]{64}:harbour\.png$/);
        expect(page.patch.wires.get('gen.image')).toBe('gen_ref.picture');
        // The photo is put to the left of the card, in the layout.
        expect(page.layout.nodes.get('gen_ref')?.kind).toBe('place');
        expect(useHistoryStore.getState().entries.length).toBe(steps + 1);
        expect(useHistoryStore.getState().entries.at(-1)!.label).toBe('Add reference');
        // Adding a reference is an edit: nothing runs until Make.
        await until('gen waits for a press with it', () => jobsOf(page).waitsForPress('gen'), 30_000);
        expect(news).not.toContain('gen started');
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('the picture made with it', () => news.includes('gen done ran') && root()?.dataset.pictureState === 'done', 30_000);

        // One Ctrl+Z takes the photo and its wire back; redo brings both.
        useHistoryStore.getState().undo();
        await until('the photo taken back', () => !page.patch.nodes.has('gen_ref'));
        expect(page.patch.wires.has('gen.image')).toBe(false);
        useHistoryStore.getState().redo();
        await until('the photo back', () => page.patch.wires.get('gen.image') === 'gen_ref.picture');
        await until('the slot filled again', () => slot('image')?.dataset.slotState === 'filled', 60_000);

        // A file the engine cannot read: the free slot says so, nothing is wired, no node stays.
        const before = useHistoryStore.getState().entries.length;
        const junk = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
        drop(junk, 'junk.png');
        await until('the slot failed', () => slot('image2')?.dataset.slotState === 'failed', 60_000);
        expect(slot('image2')!.getAttribute('aria-label')).toBe('Add a reference: this PNG is damaged');
        expect(page.patch.wires.has('gen.image2')).toBe(false);
        expect([...page.patch.nodes.keys()].sort()).toEqual(['gen', 'gen_ref']);
        expect(useHistoryStore.getState().entries.length).toBe(before);
    }, 180_000);

    it('makes two takes, goes back to the first for free with its words, and drags one out as a Photo', async () => {
        render(createElement(Card, { id: 'gen' }));
        await until('the card', () => root()?.dataset.pictureState === 'done');
        const field = screen.getByRole('textbox', { name: 'gen prompt' }) as HTMLTextAreaElement;
        news.length = 0;
        fireEvent.change(field, { target: { value: 'a red boat' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('the first take', () => news.includes('gen done ran'));
        await until('Make again', () => screen.queryByRole('button', { name: 'Make' }) && root()?.dataset.pictureState === 'done');
        news.length = 0;
        fireEvent.change(field, { target: { value: 'a green boat' } });
        fireEvent.click(screen.getByRole('button', { name: 'Make' }));
        await until('the second take', () => news.includes('gen done ran'));
        const red = await until('both in the strip', () => {
            const options = screen.queryAllByRole('option');
            const found = options.find((option) => option.getAttribute('aria-label')?.endsWith('a red boat'));
            return options.some((option) => option.getAttribute('aria-label')?.endsWith('a green boat')) && found;
        });
        const green = screen.getAllByRole('option').find((option) => option.getAttribute('aria-label')?.endsWith('a green boat'))!;
        expect(green.dataset.takeState).toBe('shown');
        expect(red.dataset.takeState).toBe('take');

        // Back to the red boat: the engine answers from what it kept.
        news.length = 0;
        fireEvent.click(red);
        await until('the kept take', () => news.includes('gen done kept'));
        await wait(300);
        expect(news.filter((line) => line.startsWith('gen '))).not.toContain('gen started');
        expect(news).not.toContain('gen done ran');
        expect(page.patch.nodes.get('gen')!.sets.get('prompt')).toBe('"a red boat"');
        await until('the words in the field', () => field.value === 'a red boat');
        await until('the ring on it', () => screen.getAllByRole('option').find((option) => option.getAttribute('aria-label')?.endsWith('a red boat'))?.dataset.takeState === 'shown');

        // Dragged out: kept as a PNG beside the patch, then a Photo that reads it.
        const hash = green.dataset.take!;
        const id = await dropTakeOnCanvas(binding, hash, { x: 900, y: 40 });
        expect(id).toBeTruthy();
        const file = page.patch.nodes.get(id!)!.sets.get('file')!;
        expect(page.patch.nodes.get(id!)!.kind).toBe('picture.file');
        expect(file).toMatch(/^blob:[0-9a-f]{64}:take\.png$/);
        expect(existsSync(join(`${patchFile}.blobs`, file.slice(5, 69)))).toBe(true);
        let read = '';
        for (let tries = 0; tries < 300 && !/ 8x\d+ /.test(read); tries++) {
            read = await pixels(`${id}.picture`);
            await wait(50);
        }
        expect(read).toMatch(/^\S+ 8x\d+ /);
    }, 180_000);

    it('going back that the kept results cannot answer after all (a result let go) runs nothing, and its step is undone', async () => {
        render(createElement(Card, { id: 'gen' }));
        await until('the card', () => root()?.dataset.pictureState === 'done');
        const before = page.patch.nodes.get('gen')!.sets.get('prompt');
        // A take as the strip shows one, whose result no longer is kept: its inputs ask for a new job.
        const [newest] = (await fetchTakes(page, 'gen', 1))!;
        const take = { ...newest!, key: 'let-go', inputs: new Map(newest!.inputs).set('prompt', '"slowly, a boat no longer kept"') };
        news.length = 0;
        const steps = useHistoryStore.getState().cursor;
        let costly = false;
        const outcome = await goBackToTake(binding, 'gen', page.kinds.get(STAND_IN_REFS_KIND), take, await filesHere(page), () => {
            costly = true;
        });
        expect(outcome).toBe('changed');
        // Every worker's job waits for a press: going back that misses runs nothing at all.
        await until('the wait for a press', () => news.includes('gen waiting press'), 30_000);
        await until('the take told costly', () => costly);
        await until('the step undone, the words back', () => page.patch.nodes.get('gen')!.sets.get('prompt') === before, 30_000);
        expect(news).not.toContain('gen started');
        expect(news).not.toContain('gen done ran');
        expect(useHistoryStore.getState().cursor).toBe(steps);
        // Taken back for good: no redo asks for that job again.
        expect(useHistoryStore.getState().entries).toHaveLength(steps);
        expect(useHistoryStore.getState().canRedo()).toBe(false);
        news.length = 0;
        useHistoryStore.getState().redo();
        await binding.idle();
        await wait(500);
        expect(page.patch.nodes.get('gen')!.sets.get('prompt')).toBe(before);
        // No job: the undo's own words may still be answered from what was kept (`gen done kept`), nothing starts or runs.
        expect(news.filter((line) => line === 'gen started' || line === 'gen done ran')).toEqual([]);
    }, 180_000);
});
