/**
 * A patch dropped on the canvas (`dropPatch.ts`), on a real engine: the folder
 * an export writes, dropped back beside the patch it came from. Every node, wire,
 * value, place, stored sound and group comes a second time, and one undo takes it back.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { collectProject } from '../coreExport';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { patchesIn, placePatch } from '../dropPatch';
import { docFromLines, type CoreDoc } from '../protocol';
import { until } from './groupsFlow';
import './kindsRun';
import { NodeSocket } from './nodeSocket';
import { CORE, OJ, skipWithoutOj } from './ojBinary';

describe.skipIf(skipWithoutOj())('a patch dropped back beside itself', () => {
    let dir = '';
    let file = '';
    let engine: ChildProcess;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const read = (path: string): CoreDoc => docFromLines(existsSync(path) ? readFileSync(path, 'utf8').split('\n') : []);

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-drop-'));
        file = join(dir, 'soundfont.oj');
        copyFileSync(join(CORE, 'examples/soundfont.oj'), file);
        cpSync(join(CORE, 'examples/soundfont.oj.blobs'), `${file}.blobs`, { recursive: true });
        engine = spawn(OJ!, ['serve', file, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${file}.ws`) ? readFileSync(`${file}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (to) => new NodeSocket(to), reconnect: false });
        binding = attachCoreGraph(session);
        useHistoryStore.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        await session.connect();
        await binding.idle();
    }, 90_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        rmSync(dir, { recursive: true, force: true });
    });

    const group = async (...ids: string[]) => {
        useGraphStore.setState({ selectedNodeIds: new Set(ids) });
        const id = await binding.groupSelected();
        await binding.idle();
        return id!;
    };

    it('brings its groups, one inside another, its places and its sound, and goes in one undo', async () => {
        const inner = await group('steps', 'sf');
        const outer = await group('beat', inner);
        await binding.idle();
        const project = await collectProject(session, 'Song');
        const dropped = project.files.map(({ path, bytes }) => ({ path: `My song/${path}`, file: new File([bytes.slice()], path.split('/').pop()!) }));
        const { patches, rest } = await patchesIn(dropped);
        expect(rest).toEqual([]);
        expect(patches).toHaveLength(1);
        expect([...patches[0]!.groups.keys()]).toEqual(['group.1', 'group.2']);
        expect(patches[0]!.blobs.size).toBe(1);

        const before = read(file);
        const steps = useHistoryStore.getState().entries.length;
        const placed = await placePatch(binding, patches[0]!, { x: 2000, y: 1000 }, null);
        await binding.idle();
        expect(placed).toMatchObject({ ids: expect.arrayContaining(['out2']) });
        const after = read(file);
        const copy = [...after.nodes].filter(([id]) => !before.nodes.has(id));
        expect(copy.map(([, { kind }]) => kind).sort()).toEqual(['audio.out', 'group.4']);
        const [copyId] = copy.find(([, { kind }]) => kind === 'group.4')!;
        const port = before.wires.get('out.audio')!.split('.')[1];
        expect(after.wires.get('out2.audio')).toBe(`${copyId}.${port}`);
        expect(outer).not.toBe(copyId);
        const kinds = (id: string, name: string) => read(join(dir, 'kinds', id, name));
        expect(kinds('group.3', 'patch.oj')).toEqual(kinds('group.1', 'patch.oj'));
        expect([...kinds('group.4', 'patch.oj').wires]).toEqual([...kinds('group.2', 'patch.oj').wires]);
        expect([...kinds('group.4', 'patch.oj').nodes.values()].map(({ kind }) => kind).sort()).toEqual(['ctl.pulse', 'group.3']);
        expect(kinds('group.4', 'patch.oj.layout')).toEqual(kinds('group.2', 'patch.oj.layout'));
        const places = [...read(`${file}.layout`).nodes].filter(([id]) => copy.some(([one]) => one === id)).map(([, { sets }]) => [Number(sets.get('x')), Number(sets.get('y'))]);
        expect([Math.min(...places.map(([x]) => x!)), Math.min(...places.map(([, y]) => y!))]).toEqual([2000, 1000]);

        expect(useHistoryStore.getState().entries.length).toBe(steps + 1);
        useHistoryStore.getState().undo();
        await binding.idle();
        expect(read(file)).toEqual(before);
    }, 60_000);

    /** A patch that is one group with an oscillator in it. */
    const oneGroup = async () => (await patchesIn([{ path: 'a.oj', file: new File(['node x group.7\n'], 'a.oj') }, { path: 'kinds/group.7/kind.oj', file: new File(['kind group.7\nout audio stream audio <- osc.audio\n'], 'kind.oj') }, { path: 'kinds/group.7/patch.oj', file: new File(['node osc audio.sine freq=220\n'], 'patch.oj') }])).patches[0]!;

    it('is none when one of its wires names no port', async () => {
        const broken = { path: 'a.oj', file: new File(['node out audio.out\nwire broken -> out.audio\n'], 'a.oj') };
        expect(await patchesIn([broken])).toEqual({ patches: [], rest: [broken.file] });
    });

    it('takes back the groups it made when the level it was let go on is gone by then', async () => {
        const before = read(file);
        const known = new Set(session.kinds.keys());
        expect(await placePatch(binding, await oneGroup(), { x: 0, y: 0 }, 'gone')).toEqual({ why: 'gone is no longer there' });
        await binding.idle();
        expect(read(file)).toEqual(before);
        // The folder stays, as after any undo of a group, with nothing in it.
        const made = [...session.kinds.keys()].filter((id) => !known.has(id));
        expect(made).toHaveLength(1);
        expect(read(join(dir, 'kinds', made[0]!, 'patch.oj')).nodes.size).toBe(0);
    }, 60_000);

    it('lands inside a group too, with a group of its own', async () => {
        const holder = [...session.patch.nodes].find(([, { kind }]) => kind === 'group.2')![0];
        expect(await placePatch(binding, await oneGroup(), { x: 0, y: 0 }, holder)).toEqual({ ids: [`${holder}/x`] });
        expect(read(join(dir, 'kinds/group.2/patch.oj')).nodes.get('x')?.kind).toMatch(/^group\.\d+$/);
    }, 60_000);
});
