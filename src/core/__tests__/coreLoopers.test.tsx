/**
 * A looper on the core: its card has a row for each layer, a press on which is
 * an edit of its `mute<n>` input, one button that records and one that plays and
 * stops; each layer that comes or goes is a step of the history; and "Pause
 * loopers" fires `pause` on every looper and `play` on the ones held.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreFace } from '../../components/Nodes/CoreFace';
import { CoreLivePanel } from '../../components/Nodes/CoreLiveFaces';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import { heldLoopers, loopersIn, readAllInsides, toggleLoopers, unreadInsides } from '../coreLoopers';
import { useInk } from '../../song/ink';
import { attachLooperTakes, goesIntoLoop, looperSeen } from '../looperTakes';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { applyOp, docFromLines, parseOp, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
// Two groups, one inside the other, each holding a looper.
KINDS.set('group.1', { id: 'group.1', in: [], out: [], patch: true } as unknown as Kind);
KINDS.set('group.2', { id: 'group.2', in: [], out: [], patch: true } as unknown as Kind);
const INSIDES: Record<string, string[]> = {
    'group.1': ['node inner audio.looper', 'node deeper group.2'],
    'group.2': ['node deepest audio.looper'],
};

function modelOf(lines: string[]): CoreModel {
    return { kinds: KINDS, patch: docFromLines(lines), layout: docFromLines([]) };
}

const frames: Array<() => void> = [];
let values = new Map<string, string>();
let say: (ref: string, value: string) => void = () => {};
const updateNodeData = vi.fn();
const fire = vi.fn(async (ref: string, _value?: number) => ({ ok: !ref.startsWith('broken.'), lines: [], reasons: ref.startsWith('broken.') ? ['no such node'] : [] }));

const request = vi.fn(async (_line: string) => ({ ok: true, lines: [], reasons: [] }));
let emit: (event: string, ...said: unknown[]) => void = () => {};

function attach(model: CoreModel) {
    values = new Map();
    const listeners = new Map<string, Set<(...said: unknown[]) => void>>();
    emit = (event, ...said) => { for (const listener of listeners.get(event) ?? []) listener(...said); };
    say = (ref, value) => {
        values.set(ref, value);
        emit('value', ref, value);
    };
    const session = {
        values,
        patch: model.patch,
        kinds: KINDS,
        on: (event: string, listener: (...said: unknown[]) => void) => {
            listeners.set(event, (listeners.get(event) ?? new Set()).add(listener));
            return () => listeners.get(event)!.delete(listener);
        },
        request,
        watch: async () => ({ ok: true, lines: [], reasons: [] }),
        unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
        fire,
        insides: new Map<string, { patch: ReturnType<typeof docFromLines>; layout: ReturnType<typeof docFromLines> }>(),
        readInside: vi.fn(async (kind: string) => {
            const inside = INSIDES[kind];
            if (!inside) return null;
            const read = { patch: docFromLines(inside), layout: docFromLines([]) };
            session.insides.set(kind, read);
            return read;
        }),
        status: 'live',
    };
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], (flush) => void frames.push(flush));
    useCoreRuntime.setState({ hub, binding: { session, model: () => model } as never, status: 'live' });
    return session;
}

function tell(lines: Record<string, string>) {
    act(() => {
        for (const [ref, value] of Object.entries(lines)) say(ref, value);
        for (const flush of frames.splice(0)) flush();
    });
}

beforeEach(() => {
    useGraphStore.setState({ updateNodeData });
});

afterEach(() => {
    cleanup();
    updateNodeData.mockReset();
    fire.mockClear();
    request.mockClear();
    frames.length = 0;
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('the looper card on the core', () => {
    const model = modelOf(['node loop audio.looper mute2=1 length=10', 'node pad ctl.lfo', 'node wired audio.looper', 'wire pad.value -> wired.mute1']);
    const nodes = projectGraph(model, emptyOverlay()).nodes;
    const layers = () => screen.queryAllByRole('button', { name: /^Layer/ }).map((row) => row.getAttribute('aria-label'));
    const show = (id = 'loop') => render(<CoreLivePanel kind="audio.looper" node={nodes.get(id)!} />);

    it('has a row for each layer there is, and a press on it is an edit of its mute', () => {
        attach(model);
        show();
        expect(layers()).toEqual([]);
        tell({ 'loop.kept': '7', 'loop.state': '3' });
        expect(layers()).toEqual(['Layer 1', 'Layer 2, muted', 'Layer 3']);
        fireEvent.click(screen.getByRole('button', { name: 'Layer 2, muted' }));
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute2: 0 });
        // One taken away leaves the others their places.
        tell({ 'loop.kept': '5' });
        expect(layers()).toEqual(['Layer 1', 'Layer 3']);
        fireEvent.click(screen.getByRole('button', { name: 'Layer 3' }));
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute3: 1 });
    });

    it('leaves a layer that a wire mutes to the wire', () => {
        attach(model);
        show('wired');
        tell({ 'wired.kept': '1', 'wired.state': '3', 'pad.value': '1' });
        fireEvent.click(screen.getByRole('button', { name: 'Layer 1, muted, by pad.value' }));
        expect(updateNodeData).not.toHaveBeenCalled();
    });

    it('lets a hand mute a layer that a fader between two moods holds', () => {
        const held = modelOf(['node loop audio.looper', 'node mood ctl.morph', 'wire mood.v1 -> loop.mute1']);
        attach(held);
        render(<CoreLivePanel kind="audio.looper" node={projectGraph(held, emptyOverlay()).nodes.get('loop')!} />);
        tell({ 'loop.kept': '1', 'loop.state': '3', 'mood.v1': '1' });
        fireEvent.click(screen.getByRole('button', { name: 'Layer 1, muted' }));
        expect(updateNodeData).toHaveBeenCalledWith('loop', { mute1: 0 });
    });

    it('takes a layer away by its number, with the cross or the Delete key', () => {
        attach(model);
        show();
        tell({ 'loop.kept': '5', 'loop.state': '3' });
        fireEvent.click(screen.getByRole('button', { name: 'loop: Take this layer away, 3' }));
        fireEvent.keyDown(screen.getByRole('button', { name: 'Layer 1' }), { key: 'Delete' });
        expect(fire.mock.calls).toEqual([['loop.drop', 3], ['loop.drop', 1]]);
    });

    it('records as the finger comes down, and plainly shows that it does', async () => {
        attach(model);
        const { container } = show();
        const card = container.querySelector('.loop-tape')!;
        const record = screen.getByRole('button', { name: 'loop: Record' });
        fireEvent.pointerDown(record, { button: 0 });
        fireEvent.click(record, { detail: 1 });
        expect(fire.mock.calls).toEqual([['loop.press']]);
        for (const [state, says, red] of [['1', 'Waiting for the beat', true], ['2', 'Stop recording', true], ['3', 'Record', false], ['4', 'Stop recording', true], ['5', 'Record', false]] as const) {
            tell({ 'loop.state': state });
            expect(record.getAttribute('aria-label')).toBe(`loop: ${says}`);
            expect(card.classList.contains('is-recording')).toBe(red);
        }
        // From a loop that stands, one press plays it and records over it.
        fire.mockClear();
        await act(async () => void fireEvent.pointerDown(record, { button: 0 }));
        expect(fire.mock.calls).toEqual([['loop.play'], ['loop.press']]);
    });

    it('has one button that plays and stops, and none for undo', () => {
        attach(model);
        show();
        expect(screen.getByRole('button', { name: 'loop: Play the loop' })).toBeDisabled();
        tell({ 'loop.kept': '1', 'loop.state': '3' });
        fireEvent.pointerDown(screen.getByRole('button', { name: 'loop: Stop the loop' }), { button: 0 });
        tell({ 'loop.state': '5' });
        fireEvent.pointerDown(screen.getByRole('button', { name: 'loop: Play the loop' }), { button: 0 });
        expect(fire.mock.calls).toEqual([['loop.stop'], ['loop.play']]);
        expect(screen.queryByRole('button', { name: /undo|last layer|pause/i })).toBeNull();
    });

    it('sets how long a loop is by keys and by typing, until there is a loop', () => {
        attach(model);
        show();
        const length = screen.getByRole('slider', { name: 'loop length' });
        expect(length).toHaveTextContent('10s');
        fireEvent.keyDown(length, { key: 'ArrowUp' });
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { length: 11 });
        const type = (text: string) => {
            fireEvent.keyDown(screen.getByRole('slider', { name: 'loop length' }), { key: 'Enter' });
            const field = screen.getByRole('textbox', { name: 'loop length in seconds' });
            fireEvent.change(field, { target: { value: text } });
            fireEvent.keyDown(field, { key: 'Enter' });
        };
        type('7,5');
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { length: 7.5 });
        // Past the longest it is as long as what is played.
        type('90');
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { length: 0 });
        tell({ 'loop.kept': '1', 'loop.state': '3', 'loop.loop': '4' });
        expect(screen.queryByRole('slider', { name: 'loop length' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'loop: Clear' }), { detail: 1 });
        expect(fire).toHaveBeenLastCalledWith('loop.clear');
    });

    it('has its two levels below, and no second buttons', () => {
        attach(model);
        const kind = KINDS.get('audio.looper')!;
        render(<CoreFace node={nodes.get('loop')!} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        expect(screen.getAllByRole('slider').map((dial) => dial.getAttribute('aria-label'))).toEqual(['Wet', 'Dry']);
        expect(screen.queryByRole('button', { name: /fire/ })).toBeNull();
    });
});

describe('what is played while a looper records', () => {
    let takes: ReturnType<typeof attachLooperTakes> | null = null;
    afterEach(() => { takes?.detach(); takes = null; });

    it('goes into the loop when the looper hears it', () => {
        const session = attach(modelOf([
            'node keys keys.in', 'node synth audio.poly', 'node room audio.reverb', 'node loop audio.looper', 'node drums audio.drums', 'node mic audio.in',
            'wire keys.notes -> synth.notes', 'wire synth.audio -> room.audio', 'node both audio.mix', 'wire room.audio -> both.a', 'wire mic.audio -> both.b', 'wire both.audio -> loop.audio',
        ]));
        takes = attachLooperTakes(session as never, useCoreRuntime.getState().hub!, async () => ({ ok: true, lines: [], undo: [], reasons: [] }));
        tell({ 'loop.kept': '0' });
        const heard = () => ['keys', 'synth', 'drums', 'mic'].filter((node) => goesIntoLoop(session, node));
        for (const [state, nodes] of [['0', []], ['1', ['synth', 'mic']], ['2', ['synth', 'mic']], ['3', []], ['4', ['synth', 'mic']], ['5', []]] as const) {
            tell({ 'loop.state': state });
            expect(heard()).toEqual(nodes);
        }
    });

    it('has the note struck as the looper began, before the page heard of it', () => {
        const session = attach(modelOf(['node synth audio.poly', 'node drums audio.drums', 'node loop audio.looper', 'wire synth.audio -> loop.audio']));
        takes = attachLooperTakes(session as never, useCoreRuntime.getState().hub!, async () => ({ ok: true, lines: [], undo: [], reasons: [] }));
        tell({ 'loop.kept': '0', 'loop.state': '0' });
        const { press, clear } = useInk.getState();
        clear();
        const now = performance.now();
        const place = { tick: 0, rolling: true, ticksPerMs: 1 };
        press('early', 60, 100, now - 2000, place, 'synth');
        press('keys', 60, 100, now - 40, place, 'synth');
        press('pads', 36, 100, now - 40, place, 'drums');
        tell({ 'loop.state': '2' });
        expect(useInk.getState().phrases.map(({ node, looped }) => [node, looped ?? false])).toEqual([['early', false], ['keys', true], ['pads', false]]);
        press('keys', 64, 100, now + 200, { ...place, tick: 240, looped: true }, 'synth');
        expect(useInk.getState().phrases.find(({ node }) => node === 'keys')!.notes.map(({ pitch }) => pitch)).toEqual([60, 64]);
        clear();
    });

    it('is heard by a looper inside a group too', async () => {
        const session = attach(modelOf(['node synth audio.poly', 'node other audio.poly', 'node box group.1', 'wire synth.audio -> box.audio']));
        await readAllInsides(session as never);
        takes = attachLooperTakes(session as never, useCoreRuntime.getState().hub!, async () => ({ ok: true, lines: [], undo: [], reasons: [] }));
        tell({ 'box/deeper/deepest.kept': '0', 'box/deeper/deepest.state': '2' });
        expect(goesIntoLoop(session, 'synth')).toBe(true);
        expect(goesIntoLoop(session, 'other')).toBe(false);
    });
});

describe('the takes of a looper in the history', () => {
    let takes: ReturnType<typeof attachLooperTakes> | null = null;
    /** What the engine takes, from anyone. */
    let op: (line: string) => void = () => {};
    const edits: string[] = [];
    let slow = false;
    const settle = () => act(async () => void await new Promise((done) => setTimeout(done)));
    const start = (model: CoreModel) => {
        const session = attach(model);
        op = (line) => act(() => {
            const parsed = parseOp(line)!;
            applyOp(session.patch, parsed);
            emit('op', parsed, line);
        });
        takes = attachLooperTakes(session as never, useCoreRuntime.getState().hub!, async (build) => {
            const lines = build(model, new Set()) ?? [];
            for (const line of lines) {
                if (slow) await Promise.resolve();
                edits.push(line);
                op(line);
            }
            return { ok: true, lines, undo: [], reasons: [] };
        });
    };
    const follow = () => {
        start(modelOf(['node loop audio.looper']));
        tell({ 'loop.state': '0', 'loop.kept': '0', 'loop.loop': '0', 'loop.position': '0', 'loop.level': '0' });
    };
    const steps = () => useHistoryStore.getState().entries.length;
    const undo = () => act(() => void useHistoryStore.getState().undo());
    const redo = () => act(() => void useHistoryStore.getState().redo());

    beforeEach(() => useHistoryStore.getState().clear());
    afterEach(() => {
        takes?.detach();
        takes = null;
        slow = false;
        edits.length = 0;
    });

    it('makes a step of each layer: undo takes it away, redo brings it back, and neither makes another', () => {
        follow();
        tell({ 'loop.state': '2' });
        tell({ 'loop.state': '3', 'loop.kept': '1' });
        tell({ 'loop.state': '4' });
        tell({ 'loop.state': '3', 'loop.kept': '3' });
        expect(steps()).toBe(2);
        undo();
        expect(fire).toHaveBeenLastCalledWith('loop.drop', 2);
        tell({ 'loop.kept': '1' });
        redo();
        expect(fire).toHaveBeenLastCalledWith('loop.back', 2);
        tell({ 'loop.kept': '3' });
        expect(steps()).toBe(2);
    });

    it('brings a layer back that was taken away, and all of a loop that was cleared', () => {
        follow();
        tell({ 'loop.state': '3', 'loop.kept': '7' });
        tell({ 'loop.kept': '5' });
        undo();
        expect(fire.mock.calls).toEqual([['loop.back', 2]]);
        tell({ 'loop.kept': '7' });
        fire.mockClear();
        tell({ 'loop.state': '0', 'loop.kept': '0' });
        undo();
        expect(fire.mock.calls).toEqual([['loop.back', 1], ['loop.back', 2], ['loop.back', 3]]);
    });

    it('leaves alone a place that another take was recorded into', () => {
        follow();
        tell({ 'loop.state': '3', 'loop.kept': '1' });
        tell({ 'loop.kept': '3' });
        undo();
        tell({ 'loop.kept': '1' });
        // A pedal lays another one there; the first is gone for good.
        tell({ 'loop.kept': '3' });
        undo();
        tell({ 'loop.kept': '1' });
        fire.mockClear();
        undo();
        expect(fire.mock.calls).toEqual([['loop.drop', 1]]);
    });

    it('calls off what is being recorded first, unless something was done since', () => {
        follow();
        expect(takes!.stopTake()).toBe(false);
        tell({ 'loop.state': '2' });
        expect(takes!.stopTake()).toBe(true);
        expect(fire.mock.calls).toEqual([['loop.undo']]);
        act(() => useHistoryStore.getState().record([{ domain: 'looper', verb: { node: 'other', back: [], drop: [] } }], [{ domain: 'looper', verb: { node: 'other', back: [], drop: [] } }], 'Something else', 'graph'));
        expect(takes!.stopTake()).toBe(false);
    });

    it('makes no step of the layers that were there before', () => {
        start(modelOf(['node loop audio.looper']));
        tell({ 'loop.state': '3', 'loop.kept': '3' });
        expect(steps()).toBe(0);
    });

    const file = (n: number) => `blob:${String(n).repeat(64)}:loop-${n}.wav`;
    const taken = (n: number, constant = file(n)) => act(() => emit('taken', 'loop', n, constant, 2));

    it('keeps each layer as a file its input names, with no step of its own, and lets go of it with the layer', () => {
        follow();
        tell({ 'loop.state': '3', 'loop.kept': '1' });
        tell({ 'loop.position': '0.5' });
        expect(request.mock.calls).toEqual([['take loop 1']]);
        taken(1);
        expect(edits.splice(0)).toEqual([`set loop.layer1 ${file(1)}`]);
        expect(steps()).toBe(1);
        // Undo takes the layer away, and its file with it; redo brings both back.
        undo();
        tell({ 'loop.kept': '0', 'loop.old': '1' });
        expect(edits.splice(0)).toEqual(['unset loop.layer1']);
        redo();
        tell({ 'loop.kept': '1', 'loop.old': '0' });
        expect(request.mock.calls).toEqual([['take loop 1'], ['take loop 1']]);
        taken(1);
        expect(edits.splice(0)).toEqual([`set loop.layer1 ${file(1)}`]);
        expect(steps()).toBe(1);
        // One that went before its file came is not named.
        tell({ 'loop.kept': '0' });
        edits.length = 0;
        taken(1);
        expect(edits).toEqual([]);
    });

    it('makes no step of a layer that comes from a file, and leaves the file named while it is read', () => {
        start(modelOf([`node loop audio.looper layer1=${file(1)}`]));
        tell({ 'loop.state': '5', 'loop.kept': '0' });
        expect(edits).toEqual([]);
        tell({ 'loop.kept': '1', 'loop.loop': '2' });
        // One let go on it, another in its place, and the undo of it.
        op(`set loop.layer2 ${file(2)}`);
        tell({ 'loop.kept': '3' });
        op(`set loop.layer2 ${file(3)}`);
        tell({ 'loop.kept': '1' });
        tell({ 'loop.kept': '3' });
        op('unset loop.layer2');
        tell({ 'loop.kept': '1' });
        expect([edits, steps(), request.mock.calls.filter(([line]) => line.startsWith('take'))]).toEqual([[], 0, []]);
        // What is taken away by hand is a step.
        tell({ 'loop.kept': '0', 'loop.old': '1' });
        expect([edits.splice(0), steps()]).toEqual([['unset loop.layer1'], 1]);
    });

    it('has a loop that played last begin with the song when the project is opened, with no step of its own', () => {
        start(modelOf([`node loop audio.looper layer1=${file(1)}`, 'node t ctl.transport']));
        // Its file is still on its way: what it did last stands.
        op('set loop.waits 1');
        tell({ 'loop.state': '0', 'loop.kept': '0' });
        tell({ 'loop.state': '6', 'loop.kept': '1', 'loop.loop': '2' });
        tell({ 'loop.state': '3' });
        expect(edits).toEqual([]);
        // Stopped by hand it stays stopped; held with the song it is as it was.
        tell({ 'loop.state': '5' });
        expect(edits.splice(0)).toEqual(['unset loop.waits']);
        tell({ 'loop.state': '3' });
        tell({ 'loop.state': '6' });
        expect(edits.splice(0)).toEqual(['set loop.waits 1']);
        expect(steps()).toBe(0);
    });

    it('keeps a loop in the project when the engine crashes: a fresh one has nothing until it has read the files', () => {
        start(modelOf(['node loop audio.looper', 'node t ctl.transport']));
        tell({ 'loop.state': '0', 'loop.kept': '0' });
        tell({ 'loop.state': '3', 'loop.kept': '1' });
        taken(1);
        tell({ 'loop.kept': '3' });
        taken(2);
        expect(edits.splice(0)).toEqual(['set loop.waits 1', `set loop.layer1 ${file(1)}`, `set loop.layer2 ${file(2)}`]);
        const made = steps();
        for (const _ of [1, 2]) {
            act(() => emit('status', 'retrying'));
            act(() => emit('status', 'live'));
            // Layers first, while the state is still what the last engine said; then an empty one, and one at a time.
            tell({ 'loop.kept': '0' });
            tell({ 'loop.state': '0' });
            tell({ 'loop.state': '5', 'loop.kept': '1', 'loop.loop': '2' });
            tell({ 'loop.kept': '3' });
            tell({ 'loop.state': '3' });
            expect([edits, steps()]).toEqual([[], made]);
        }
        // From then on what goes, goes: a step, and its file with it.
        tell({ 'loop.kept': '1', 'loop.old': '2' });
        expect([edits.splice(0), steps()]).toEqual([['unset loop.layer2'], made + 1]);
        tell({ 'loop.state': '0', 'loop.kept': '0', 'loop.old': '1' });
        expect(edits.splice(0)).toEqual(['unset loop.layer1', 'unset loop.waits']);
    });

    it('lets go of every file, clear after clear, and draws each layer as it was', async () => {
        // The engine answers an edit later, and one line after the other.
        slow = true;
        follow();
        tell({ 'loop.state': '2', 'loop.level': '0.5', 'loop.loop': '1' });
        tell({ 'loop.loop': '2' });
        tell({ 'loop.state': '3', 'loop.kept': '1' });
        tell({ 'loop.state': '4', 'loop.position': '0.1', 'loop.level': '0.2' });
        tell({ 'loop.position': '0.3' });
        tell({ 'loop.state': '3', 'loop.kept': '3' });
        const seen = () => [...looperSeen(useCoreRuntime.getState().hub, 'loop')!.memory.layers];
        const shapes = seen();
        // The first along the whole loop, the second where it was recorded.
        expect(shapes.map(([n, shape]) => [n, [...shape!.keys()].filter((part) => !Number.isNaN(shape![part])).length])).toEqual([[1, 96], [2, 20]]);
        const name = async () => {
            taken(1);
            taken(2);
            await settle();
            expect(edits.splice(0)).toEqual([`set loop.layer1 ${file(1)}`, `set loop.layer2 ${file(2)}`]);
            tell({ 'loop.old': '0' });
        };
        await name();
        for (const time of [1, 2, 3]) {
            const made = steps();
            tell({ 'loop.state': '0', 'loop.kept': '0', 'loop.old': '3' });
            await settle();
            expect([edits.splice(0), steps()]).toEqual([['unset loop.layer1', 'unset loop.layer2'], made + (time === 1 ? 1 : 0)]);
            tell({ 'loop.old': '0' });
            fire.mockClear();
            undo();
            expect(fire.mock.calls).toEqual([['loop.back', 1], ['loop.back', 2]]);
            tell({ 'loop.kept': '1' });
            tell({ 'loop.state': '3', 'loop.kept': '3' });
            await name();
            expect(seen()).toEqual(shapes);
            useHistoryStore.getState().redo();
        }
    });

    it('sees what became of the layers while nobody listened: a clear, and a take in the place of another', () => {
        const away = () => {
            act(() => emit('status', 'retrying'));
            act(() => emit('status', 'live'));
        };
        start(modelOf([`node loop audio.looper layer1=${file(1)}`]));
        tell({ 'loop.state': '3', 'loop.kept': '1', 'loop.old': '0' });
        away();
        tell({ 'loop.kept': '1', 'loop.old': '1', 'loop.state': '3' });
        expect(request.mock.calls).toEqual([['take loop 1']]);
        taken(1, file(2));
        tell({ 'loop.position': '0.2' });
        tell({ 'loop.old': '0' });
        expect([edits.splice(0), request.mock.calls.length]).toEqual([[`set loop.layer1 ${file(2)}`], 1]);
        away();
        tell({ 'loop.kept': '0', 'loop.old': '1', 'loop.state': '0' });
        expect([edits.splice(0), steps()]).toEqual([['unset loop.layer1'], 0]);
    });

    it('takes no step from a looper that failed and reads its files again', () => {
        start(modelOf([`node loop audio.looper layer1=${file(1)}`]));
        tell({ 'loop.state': '3', 'loop.kept': '1', 'loop.old': '0' });
        act(() => emit('failed', "node 'loop' is started again: it ran for longer than a block"));
        tell({ 'loop.state': '0', 'loop.kept': '0' });
        tell({ 'loop.state': '5', 'loop.kept': '1' });
        expect([edits, steps()]).toEqual([[], 0]);
        tell({ 'loop.state': '0', 'loop.kept': '0', 'loop.old': '1' });
        expect([edits, steps()]).toEqual([['unset loop.layer1'], 1]);
    });

    it('keeps a layer recorded in the place of a file that cannot be read', () => {
        start(modelOf([`node loop audio.looper layer1=${file(1)} layer2=${file(2)}`]));
        tell({ 'loop.state': '5', 'loop.kept': '1', 'loop.old': '0' });
        tell({ 'loop.state': '4' });
        tell({ 'loop.state': '3', 'loop.kept': '3', 'loop.old': '2' });
        expect([request.mock.calls, steps()]).toEqual([[['take loop 2']], 1]);
        taken(2, file(3));
        expect(edits).toEqual([`set loop.layer2 ${file(3)}`]);
    });

    it('lets go of the files a take is recorded over, also when a fresh engine had not read them yet', () => {
        start(modelOf([`node loop audio.looper layer1=${file(1)} layer2=${file(2)}`]));
        tell({ 'loop.state': '0', 'loop.kept': '0' });
        expect(edits).toEqual([]);
        tell({ 'loop.state': '2' });
        expect(edits.splice(0)).toEqual(['unset loop.layer1', 'unset loop.layer2']);
    });

    it('names no files in a group that is used twice: both would get them', async () => {
        const session = attach(modelOf(['node a group.2', 'node b group.2', 'node loop audio.looper']));
        await session.readInside('group.2');
        takes = attachLooperTakes(session as never, useCoreRuntime.getState().hub!, async () => ({ ok: true, lines: [], undo: [], reasons: [] }));
        tell({ 'a/deepest.state': '3', 'a/deepest.kept': '1', 'loop.state': '3', 'loop.kept': '1' });
        expect(request.mock.calls).toEqual([['take loop 1']]);
    });

    it('keeps the layers of a looper in a group, though the group is read after the patch', async () => {
        const session = attach(modelOf(['node box group.2']));
        takes = attachLooperTakes(session as never, useCoreRuntime.getState().hub!, async (build, _label, options) => {
            for (const line of build(modelOf([]), new Set()) ?? []) edits.push(`${options?.holder}: ${line}`);
            return { ok: true, lines: [], undo: [], reasons: [] };
        });
        await session.readInside('group.2');
        await act(async () => emit('insideRead', 'group.2'));
        tell({ 'box/deepest.state': '3', 'box/deepest.kept': '1' });
        expect(request.mock.calls).toEqual([['take box/deepest 1']]);
        const made = steps();
        // The engine crashes: the next one has the patch read at once, and the group a moment later.
        emit('status', 'connecting');
        session.insides.clear();
        await act(async () => emit('loaded', {}));
        session.insides.set('group.2', { patch: docFromLines([`node deepest audio.looper layer1=${file(1)}`]), layout: docFromLines([]) });
        await act(async () => emit('insideRead', 'group.2'));
        tell({ 'box/deepest.state': '0', 'box/deepest.kept': '0' });
        tell({ 'box/deepest.state': '3', 'box/deepest.kept': '1' });
        expect([edits, steps()]).toEqual([[], made]);
        // What is taken away then goes from the group.
        tell({ 'box/deepest.kept': '0', 'box/deepest.old': '1' });
        expect([edits, steps()]).toEqual([['box: unset deepest.layer1'], made + 1]);
    });

    it('waits until every group is read before it names a file in one: another may use it too', async () => {
        const session = attach(modelOf(['node a group.2', 'node b group.1']));
        await session.readInside('group.2');
        takes = attachLooperTakes(session as never, useCoreRuntime.getState().hub!, async () => ({ ok: true, lines: [], undo: [], reasons: [] }));
        tell({ 'a/deepest.state': '3', 'a/deepest.kept': '1' });
        expect(request).not.toHaveBeenCalled();
        await session.readInside('group.1');
        await act(async () => emit('insideRead', 'group.1'));
        expect(request).not.toHaveBeenCalled();
    });
});

describe('Pause loopers on the core', () => {
    const model = modelOf(['node a audio.looper', 'node lp audio.lowpass', 'node b audio.looper']);

    it('finds the loopers of the patch, and those a pause holds', () => {
        const session = attach(model);
        expect(loopersIn(session)).toEqual(['a', 'b']);
        expect(heldLoopers(session)).toEqual([]);
        values.set('b.state', '6');
        values.set('a.state', '3');
        expect(heldLoopers(session)).toEqual(['b']);
    });

    it('holds every looper, and with one held lets the held ones go on', async () => {
        const session = attach(model);
        await toggleLoopers(session);
        expect(fire.mock.calls).toEqual([['a.pause'], ['b.pause']]);
        fire.mockClear();
        values.set('a.state', '6');
        values.set('b.state', '5');
        await toggleLoopers(session);
        // A stopped looper is not held: play would start it from its beginning.
        expect(fire.mock.calls).toEqual([['a.play']]);
    });

    it('finds loopers inside groups by their path, reading the insides it has not read', async () => {
        const session = attach(modelOf(['node a audio.looper', 'node g group.1']));
        expect(loopersIn(session)).toEqual(['a']);
        expect(unreadInsides(session)).toEqual(['group.1']);
        await readAllInsides(session);
        expect(unreadInsides(session)).toEqual([]);
        expect(loopersIn(session)).toEqual(['a', 'g/inner', 'g/deeper/deepest']);
        values.set('g/deeper/deepest.state', '6');
        expect(heldLoopers(session)).toEqual(['g/deeper/deepest']);
    });

    it('holds the loopers inside groups too, reading the insides first', async () => {
        const session = attach(modelOf(['node a audio.looper', 'node g group.1']));
        await toggleLoopers(session);
        expect(fire.mock.calls).toEqual([['a.pause'], ['g/inner.pause'], ['g/deeper/deepest.pause']]);
        fire.mockClear();
        values.set('g/inner.state', '6');
        await toggleLoopers(session);
        expect(fire.mock.calls).toEqual([['g/inner.play']]);
    });

    it('says what the engine refused', async () => {
        const session = attach(modelOf(['node broken audio.looper', 'node a audio.looper']));
        expect(await toggleLoopers(session)).toEqual(['no such node']);
    });
});
