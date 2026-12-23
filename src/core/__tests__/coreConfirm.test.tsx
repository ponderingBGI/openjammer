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
import { applyOp, docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const GROUP: Kind = { id: 'group.box', dir: '/song/kinds/group.box', patch: true, in: [{ name: 'prompt', flow: 'value', type: 'text' }], out: [] };
/** A group whose words go out through an exposed output; and a group with that group inside, whose output is the inner one's. */
const WORDS: Kind = { id: 'group.words', dir: '/song/kinds/group.words', patch: true, in: [], out: [{ name: 'text', flow: 'value', type: 'text', inside: ['words.text'] }] };
const DEEP: Kind = { id: 'group.deep', dir: '/song/kinds/group.deep', patch: true, in: [], out: [{ name: 'said', flow: 'value', type: 'text', inside: ['mid.text'] }] };
/** A group with no ports, whose inside is read only after its node is drawn. */
const LONE: Kind = { id: 'group.lone', dir: '/song/kinds/group.lone', patch: true, in: [], out: [] };
const KINDS = new Map([...(shipped as Kind[]), GROUP, WORDS, DEEP, LONE].map((kind) => [kind.id, kind]));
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
    'node outer group.words',
    'node far picture.openai',
    'wire outer.text -> far.prompt',
    'node deep group.deep',
    'node farther picture.codex',
    'wire deep.said -> farther.prompt',
    'node lonely group.lone',
];
const model: CoreModel = { kinds: KINDS, patch: docFromLines(PATCH), layout: docFromLines([]) };
const insides = new Map([
    ['group.box', { patch: docFromLines(['node gen picture.openai']), layout: docFromLines([]) }],
    // `side` is inside with the words, and nothing the words give reaches it.
    ['group.words', { patch: docFromLines(['node words text.join a="a harbour"', 'node side picture.openai']), layout: docFromLines([]) }],
    ['group.deep', { patch: docFromLines(['node mid group.words']), layout: docFromLines([]) }],
]);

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
    // A node inside a group is drawn from its level, named as the canvas names it (`outer/words`).
    const at = id.lastIndexOf('/');
    const level: CoreModel = at < 0 ? model : { ...model, patch: insides.get('group.words')!.patch };
    const local = id.slice(at + 1);
    const node = { ...projectGraph(level, emptyOverlay()).nodes.get(local)!, id };
    const kind = KINDS.get(level.patch.nodes.get(local)!.kind)!;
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

    it('follows a group\'s exposed outputs up into the patch around it, at any depth', () => {
        expect(downstreamJobs(session, 'outer/words')).toEqual(['far']);
        expect(downstreamJobs(session, 'deep/mid/words')).toEqual(['farther']);
        // Nothing the words give reaches the job beside them inside.
        expect(downstreamJobs(session, 'outer/side')).toEqual(['outer/side']);
    });

    it('follows a cable taken out and put back', () => {
        const [to, from] = [...session.patch.wires].find(([to]) => to.startsWith('one.'))!;
        const before = downstreamJobs(session, 'words');
        applyOp(session.patch, { op: 'unwire', to });
        expect(downstreamJobs(session, 'words')).not.toContain('one');
        applyOp(session.patch, { op: 'wire', from, to });
        expect(new Set(downstreamJobs(session, 'words'))).toEqual(new Set(before));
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
        expect(jobs.liveUnkept('two')).toBe(false);
    });

    it('knows a change the engine could not write down holds for this run only', async () => {
        const jobs = jobsOf(session);
        await turn();
        session.request.mockImplementationOnce(async () => ({ ok: true, lines: [{ head: 'live', rest: 'two off unkept' }], reasons: [] }));
        await act(async () => {
            await jobs.setLive('two', false);
        });
        expect(jobs.isLive('two')).toBe(false);
        expect(jobs.liveUnkept('two')).toBe(true);
        await act(async () => {
            await jobs.setLive('two', false);
        });
        expect(jobs.liveUnkept('two')).toBe(false);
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
        // For the edit right before it: the engine makes nothing if it refused that edit.
        expect(press).toHaveBeenCalledWith('words', true);
        expect(updateNodeData.mock.invocationCallOrder[0]!).toBeLessThan(press.mock.invocationCallOrder[0]!);
        // Leaving the field saves, and confirms nothing.
        fireEvent.change(field, { target: { value: 'a tower' } });
        fireEvent.blur(field);
        expect(updateNodeData).toHaveBeenLastCalledWith('words', { a: 'a tower' });
        expect(press).toHaveBeenCalledTimes(1);
    });

    it('Enter in a field of a node inside a group presses it when its words go out to a job outside', async () => {
        face('outer/words');
        await turn();
        const field = screen.getByRole('textbox', { name: 'outer/words a' });
        fireEvent.change(field, { target: { value: 'a lighthouse' } });
        fireEvent.keyDown(field, { key: 'Enter' });
        expect(updateNodeData).toHaveBeenCalledWith('outer/words', { a: 'a lighthouse' });
        expect(press).toHaveBeenCalledTimes(1);
        expect(press).toHaveBeenCalledWith('outer/words', true);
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

    it('shows on a node inside a group while the job outside its exposed output waits for a press', async () => {
        const { container } = face('outer/words');
        await turn();
        tell('job outer/side waiting press');
        expect(container.querySelector('[data-core-make]')).toBeNull();
        tell('job far waiting press');
        const make = screen.getByRole('button', { name: 'outer/words: Make' });
        expect(make.closest('.oj-node__header')).not.toBeNull();
        fireEvent.click(make);
        expect(press).toHaveBeenCalledWith('outer/words');
        tell('job far done kept 0.000');
        expect(container.querySelector('[data-core-make]')).toBeNull();
    });

    it('shows on a group once its inside is read after the node was drawn', async () => {
        jobsAnswer = { ok: true, lines: [{ head: 'waiting', rest: 'lonely/gen press' }], reasons: [] };
        const { container } = face('lonely');
        await turn();
        expect(container.querySelector('[data-core-make]')).toBeNull();
        // The inside comes: its nodes, and no wire.
        insides.set('group.lone', { patch: docFromLines(['node gen picture.openai']), layout: docFromLines([]) });
        try {
            act(() => {
                const nodes = new Map(useGraphStore.getState().nodes);
                nodes.set('lonely/gen', { ...projectGraph(model, emptyOverlay()).nodes.get('lone')!, id: 'lonely/gen' });
                useGraphStore.setState({ nodes });
            });
            await turn();
            expect(screen.getByRole('button', { name: 'lonely: Make' })).toBeTruthy();
        } finally {
            insides.delete('group.lone');
        }
    });

    it('does not show on a node whose own downstream is made, while another node\'s job waits', async () => {
        const { container } = face('plasma');
        await turn();
        tell('job lone waiting press');
        expect(container.querySelector('[data-core-make]')).toBeNull();
    });
});
