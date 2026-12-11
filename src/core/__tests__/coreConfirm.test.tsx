/**
 * Saving and making are two things: a change of a field is sent at once and
 * runs nothing; Enter in it is the confirm, `make <node>`, sent right behind
 * the edit, which the engine flows to every worker's job downstream. A node
 * that feeds a job waiting for a press shows one small Make, gone once
 * nothing downstream is behind. What is downstream is read from the wires.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NodeShell } from '@openjammer/oj-ui';
import { CoreFace, CoreMakeDownstream } from '../../components/Nodes/CoreFace';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import { downstreamJobs, isWorkerJob } from '../coreConfirm';
import { _forgetJobsForTests, jobsOf, parseJobNews, readMaking } from '../coreJobs';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const GROUP: Kind = { id: 'group.box', dir: '/song/kinds/group.box', patch: true, in: [{ name: 'prompt', flow: 'value', type: 'text' }], out: [] };
const KINDS = new Map([...(shipped as Kind[]), GROUP].map((kind) => [kind.id, kind]));
/** A prompt node feeding two generators, one of which feeds a third; a group with a generator inside; one alone; a sandbox job. */
const PATCH = [
    'node words text.join a="a harbour"',
    'node one picture.openai',
    'node two picture.openai',
    'node three picture.codex',
    'node box group.box',
    'node lone picture.openai',
    'node plasma picture.plasma',
    'wire words.text -> one.prompt',
    'wire words.text -> two.prompt',
    'wire one.picture -> three.image',
    'wire words.text -> box.prompt',
];
const model: CoreModel = { kinds: KINDS, patch: docFromLines(PATCH), layout: docFromLines([]) };
const insides = new Map([['group.box', { patch: docFromLines(['node gen picture.openai']), layout: docFromLines([]) }]]);

const heard = new Map<string, Set<(...args: unknown[]) => void>>();
let jobsAnswer = { ok: true, lines: [] as Array<{ head: string; rest: string }>, reasons: [] as string[] };
const session = {
    values: new Map<string, string>(),
    patch: model.patch,
    kinds: KINDS,
    insides,
    on: (event: string, listener: (...args: unknown[]) => void) => {
        if (!heard.has(event)) heard.set(event, new Set());
        heard.get(event)!.add(listener);
        return () => heard.get(event)?.delete(listener);
    },
    watch: async () => ({ ok: true, lines: [], reasons: [] }),
    unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
    request: vi.fn(async (line: string) => {
        if (line === 'jobs') return jobsAnswer;
        if (line.startsWith('make ')) return { ok: true, lines: [{ head: 'making', rest: 'one started' }, { head: 'making', rest: 'two started' }], reasons: [] };
        if (line.startsWith('live ')) return { ok: true, lines: [{ head: 'live', rest: line.slice('live '.length) }], reasons: [] };
        return { ok: true, lines: [], reasons: [] };
    }),
};
const updateNodeData = vi.fn();
const press = vi.fn((node: string) => session.request(`make ${node}`));

/** The engine says a line of job news to every client (`job one waiting press`). */
function tell(line: string) {
    const read = parseJobNews(line.replace(/^job /, ''))!;
    act(() => heard.get('job')?.forEach((listener) => listener(read.node, read.news)));
}

const turn = () => act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
});

function face(id: string) {
    const node = projectGraph(model, emptyOverlay()).nodes.get(id)!;
    const kind = KINDS.get(model.patch.nodes.get(id)!.kind)!;
    const manifest = manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind));
    // As `NodeWrapper` draws a core node: the face in the body, the small Make in the header.
    return render(<NodeShell title={id} headerAction={<CoreMakeDownstream nodeId={id} />}><CoreFace node={node} manifest={manifest} kind={kind} /></NodeShell>);
}

beforeEach(() => {
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], () => {});
    useCoreRuntime.setState({ hub, binding: { session, press } as never, status: 'live' });
    useGraphStore.setState({ updateNodeData });
});

afterEach(() => {
    cleanup();
    updateNodeData.mockReset();
    press.mockClear();
    session.request.mockClear();
    _forgetJobsForTests(session);
    heard.clear();
    jobsAnswer = { ok: true, lines: [], reasons: [] };
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('what a press reaches', () => {
    it('is every worker\'s job downstream, through generators and into groups, and never a sandbox job', () => {
        expect(downstreamJobs(session, 'words')).toEqual(['one', 'two', 'box/gen', 'three']);
        expect(downstreamJobs(session, 'one')).toEqual(['one', 'three']);
        expect(downstreamJobs(session, 'lone')).toEqual(['lone']);
        expect(downstreamJobs(session, 'box/gen')).toEqual(['box/gen']);
        // A press at a group flows into the jobs inside it.
        expect(downstreamJobs(session, 'box')).toEqual(['box/gen']);
        // A job inside the sandbox is free and runs by itself: nothing to press.
        expect(isWorkerJob(KINDS.get('picture.plasma'))).toBe(false);
        expect(downstreamJobs(session, 'plasma')).toEqual([]);
        expect(downstreamJobs(session, 'nothing')).toEqual([]);
    });

    it('reads the answer line by line: its own node first, else the first it reached, else nothing to make', () => {
        const answer = (rests: string[]) => ({ ok: true, lines: rests.map((rest) => ({ head: 'making', rest })), reasons: [] });
        expect(readMaking(answer(['one started', 'two kept', 'three waiting']), 'two')).toEqual({
            outcome: 'kept',
            reached: [{ node: 'one', outcome: 'started' }, { node: 'two', outcome: 'kept' }, { node: 'three', outcome: 'waiting' }],
        });
        expect(readMaking(answer(['one waiting press', 'two done']), 'words').outcome).toBe('waiting press');
        expect(readMaking(answer([]), 'words')).toEqual({ outcome: 'done', reached: [] });
        // An engine from before presses flowed: one line, its node's.
        expect(readMaking(answer(['gen running']), 'gen').outcome).toBe('running');
    });
});

describe('the live latch on the job board', () => {
    it('is read from `jobs`, follows the news, and is set with `live <node> on|off`', async () => {
        jobsAnswer = { ok: true, lines: [{ head: 'live', rest: 'one' }, { head: 'waiting', rest: 'two press' }], reasons: [] };
        const jobs = jobsOf(session);
        await turn();
        expect(jobs.isLive('one')).toBe(true);
        expect(jobs.isLive('two')).toBe(false);
        expect(jobs.waitsForPress('two')).toBe(true);
        act(() => heard.get('live')?.forEach((listener) => listener('one', false)));
        expect(jobs.isLive('one')).toBe(false);
        await act(async () => {
            await jobs.setLive('two', true);
        });
        expect(session.request).toHaveBeenCalledWith('live two on');
        expect(jobs.isLive('two')).toBe(true);
    });
});

describe('Enter is the confirm', () => {
    it('typing sends nothing; Enter sends the edit and then `make <node>` right behind it', async () => {
        face('words');
        await turn();
        const field = screen.getByRole('textbox', { name: 'words a' });
        fireEvent.change(field, { target: { value: 'a lighthouse' } });
        expect(updateNodeData).not.toHaveBeenCalled();
        expect(press).not.toHaveBeenCalled();
        fireEvent.keyDown(field, { key: 'Enter' });
        expect(updateNodeData).toHaveBeenCalledWith('words', { a: 'a lighthouse' });
        expect(press).toHaveBeenCalledTimes(1);
        expect(press).toHaveBeenCalledWith('words');
        expect(updateNodeData.mock.invocationCallOrder[0]!).toBeLessThan(press.mock.invocationCallOrder[0]!);
        // Leaving the field saves, and confirms nothing.
        fireEvent.change(field, { target: { value: 'a tower' } });
        fireEvent.blur(field);
        expect(updateNodeData).toHaveBeenLastCalledWith('words', { a: 'a tower' });
        expect(press).toHaveBeenCalledTimes(1);
    });

    it('Enter on a field of a node that feeds no worker\'s job saves and presses nothing', async () => {
        const node = projectGraph({ ...model, patch: docFromLines(['node solo text.join']) }, emptyOverlay()).nodes.get('solo')!;
        const kind = KINDS.get('text.join')!;
        render(<CoreFace node={node} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        await turn();
        const field = screen.getByRole('textbox', { name: 'solo a' });
        fireEvent.change(field, { target: { value: 'x' } });
        fireEvent.keyDown(field, { key: 'Enter' });
        expect(updateNodeData).toHaveBeenCalledWith('solo', { a: 'x' });
        expect(press).not.toHaveBeenCalled();
    });

    it('presses nothing on an engine that does not run jobs beside the patch', async () => {
        jobsAnswer = { ok: false, lines: [], reasons: ["unknown request 'jobs'"] };
        face('words');
        await turn();
        const field = screen.getByRole('textbox', { name: 'words a' });
        fireEvent.change(field, { target: { value: 'a lighthouse' } });
        fireEvent.keyDown(field, { key: 'Enter' });
        expect(updateNodeData).toHaveBeenCalledTimes(1);
        expect(press).not.toHaveBeenCalled();
    });
});

describe('the Make control on a node whose downstream is behind', () => {
    it('shows while a job it feeds waits for a press, presses this node, and goes once nothing downstream is behind', async () => {
        const { container } = face('words');
        await turn();
        expect(container.querySelector('[data-core-make]')).toBeNull();
        tell('job one waiting press');
        tell('job box/gen waiting press');
        const make = screen.getByRole('button', { name: 'words: Make' });
        // In the header, so the node does not grow when it comes.
        expect(make.closest('.oj-node__header')).not.toBeNull();
        expect(container.querySelector('.oj-node__content [data-core-make]')).toBeNull();
        // Icon only: a glyph, no words.
        expect(make.textContent).toBe('');
        expect(make.querySelector('svg')).not.toBeNull();
        fireEvent.click(make);
        expect(press).toHaveBeenCalledWith('words');
        tell('job one started');
        // The group's job still waits.
        expect(screen.getByRole('button', { name: 'words: Make' })).toBeTruthy();
        tell('job box/gen done kept 0.000');
        expect(container.querySelector('[data-core-make]')).toBeNull();
    });

    it('does not show on a node whose own downstream is made, while another node\'s job waits', async () => {
        const { container } = face('plasma');
        await turn();
        tell('job lone waiting press');
        expect(container.querySelector('[data-core-make]')).toBeNull();
    });
});
