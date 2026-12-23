/**
 * Inputs a core node's card shows only while they are of use: a looper's
 * `mute<n>` socket shows once layer n exists, always when a wire feeds it,
 * and every one while a wire is being dragged. The rest of its inputs, and
 * every input of a kind with no rule, always show.
 */

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NodeWrapper } from '../../components/Nodes/NodeWrapper';
import { registerDynamicPlugin } from '../../engine/dynamicRegistry';
import { useCanvasStore } from '../../store/canvasStore';
import { useGraphStore } from '../../store/graphStore';
import { CORE_PARTS } from '../coreMode';
import { provideCoreParts } from '../coreParts';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import { hiddenInputCount, inputShown } from '../shownInputs';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const frames: Array<() => void> = [];
let say: (ref: string, value: string) => void = () => {};
const unregister: Array<() => void> = [];

/** Render the card of `loop` in a patch with these lines, the engine having said `layers`. */
function card(lines: string[], layers: string | undefined, id = 'loop') {
    const model: CoreModel = { kinds: KINDS, patch: docFromLines(lines), layout: docFromLines([]) };
    const projected = projectGraph(model, emptyOverlay());
    const values = new Map<string, string>();
    const listeners = new Set<(ref: string, value: string) => void>();
    say = (ref, value) => {
        values.set(ref, value);
        for (const listener of listeners) listener(ref, value);
    };
    const session = {
        values,
        patch: model.patch,
        insides: new Map(),
        kinds: KINDS,
        on: (_event: string, listener: (ref: string, value: string) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
        watch: async () => ({ ok: true, lines: [], reasons: [] }),
        unwatch: async () => ({ ok: true, lines: [], reasons: [] }),
        fire: async () => ({ ok: true, lines: [], reasons: [] }),
        request: async () => ({ ok: true, lines: [], reasons: [] }),
    };
    if (layers !== undefined) values.set('loop.layers', layers);
    const hub = new CoreValueHub(session as unknown as ConstructorParameters<typeof CoreValueHub>[0], (flush) => void frames.push(flush));
    useCoreRuntime.setState({ hub, binding: { session, model: () => model, onNotice: () => () => {} } as never, status: 'live' });
    useGraphStore.setState((state) => ({ nodes: projected.nodes, connections: projected.connections, connectionsByNode: state._rebuildConnectionIndex(projected.connections) }));
    return render(<NodeWrapper node={projected.nodes.get(id)!} />);
}

/** The input sockets the card draws. */
const sockets = (container: HTMLElement) =>
    [...container.querySelectorAll('[data-node-id="loop"][data-port-id]')]
        .map((el) => el.getAttribute('data-port-id')!)
        .filter((id, at, all) => all.indexOf(id) === at);
const mutes = (container: HTMLElement) => sockets(container).filter((id) => /^mute\d$/.test(id));

beforeEach(() => {
    provideCoreParts(CORE_PARTS);
    for (const kind of KINDS.values()) unregister.push(registerDynamicPlugin(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind)));
});

afterEach(() => {
    cleanup();
    for (const off of unregister.splice(0)) off();
    provideCoreParts(null);
    frames.length = 0;
    useCanvasStore.setState({ isConnecting: false, connectingFrom: null });
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('the inputs a looper\'s card shows', () => {
    it('shows no mute socket while the looper has no layer, and every other input', () => {
        const { container } = card(['node loop audio.looper'], '0');
        expect(mutes(container)).toEqual([]);
        for (const port of ['audio', 'record', 'play', 'stop', 'pause', 'clear', 'undo', 'beat', 'length', 'wet', 'dry']) {
            expect(sockets(container)).toContain(port);
        }
    });

    it('shows a mute socket for each layer there is, and more as layers come', () => {
        const { container } = card(['node loop audio.looper'], '2');
        expect(mutes(container)).toEqual(['mute1', 'mute2']);
        act(() => {
            say('loop.layers', '3');
            for (const flush of frames.splice(0)) flush();
        });
        expect(mutes(container)).toEqual(['mute1', 'mute2', 'mute3']);
    });

    it('always shows a mute a wire feeds: a wired mute7 with one layer gives 1 and 7', () => {
        const { container } = card(['node loop audio.looper', 'node pad ctl.lfo', 'wire pad.value -> loop.mute7'], '1');
        expect(mutes(container)).toEqual(['mute1', 'mute7']);
    });

    it('shows every mute while a wire is dragged, so one can be wired before its layer exists', () => {
        const { container } = card(['node loop audio.looper', 'node pad ctl.lfo'], '0');
        expect(mutes(container)).toEqual([]);
        act(() => useCanvasStore.getState().startConnecting('pad', 'value'));
        expect(mutes(container)).toEqual(['mute1', 'mute2', 'mute3', 'mute4', 'mute5', 'mute6', 'mute7', 'mute8']);
        act(() => useCanvasStore.getState().stopConnecting());
        expect(mutes(container)).toEqual([]);
    });
});

describe('the rule', () => {
    it('hides only a looper\'s mutes of layers it lacks, and nothing of other kinds', () => {
        const read = (layers: string) => (ref: string) => (ref === 'loop.layers' ? layers : undefined);
        expect(inputShown('audio.looper', 'loop', 'mute3', read('2'))).toBe(false);
        expect(inputShown('audio.looper', 'loop', 'mute2', read('2'))).toBe(true);
        expect(inputShown('audio.looper', 'loop', 'wet', read('0'))).toBe(true);
        expect(inputShown('audio.lowpass', 'lp', 'cutoff', () => undefined)).toBe(true);
        expect(hiddenInputCount('audio.looper')).toBe(8);
        expect(hiddenInputCount('audio.lowpass')).toBe(0);
    });

    it('sizes a fresh looper card without its eight hidden mute sockets', () => {
        const looper = KINDS.get('audio.looper')!;
        const shorter = { ...looper, id: 'test.looper' };
        // The same kind under an id with no rule draws every input.
        expect(genericDefinition(shorter).dimensions!.height - genericDefinition(looper).dimensions!.height).toBeGreaterThanOrEqual(8 * 32);
    });
});

describe('the outputs a Photo shows', () => {
    /** A Photo's output sockets, and whether each is drawn at rest. */
    const outputs = (container: HTMLElement) =>
        [...container.querySelectorAll<HTMLElement>('[data-node-id="photo"][data-port-id]')].map((el) => `${el.dataset.portId}${el.closest('[data-socket-at-rest="hidden"]') ? ':hidden' : ''}`);

    it('shows one socket, its picture, and `said` only once a wire takes it', () => {
        const alone = card(['node photo picture.file'], undefined, 'photo');
        expect(outputs(alone.container)).toEqual(['picture', 'said:hidden']);
        cleanup();
        const wired = card(['node photo picture.file', 'node gen picture.codex', 'wire photo.said -> gen.prompt'], undefined, 'photo');
        expect(outputs(wired.container)).toEqual(['picture', 'said']);
    });
});

describe('the inputs a Picture card shows while a wire is dragged', () => {
    const inputs = (container: HTMLElement) =>
        [...container.querySelectorAll<HTMLElement>('.oj-port[data-node-id="gen"][data-port-id]')].map((el) => el.dataset.portId!).filter((id) => !['picture', 'said'].includes(id));

    it('shows its hidden inputs for a number or a text, and none for a picture: its slots take that, and the card does not jump', () => {
        const { container } = card(['node gen picture.codex', 'node fill picture.fill', 'node lfo ctl.lfo'], undefined, 'gen');
        expect(inputs(container)).toEqual([]);
        act(() => useCanvasStore.getState().startConnecting('lfo', 'value'));
        expect(inputs(container)).toContain('take');
        act(() => useCanvasStore.getState().stopConnecting());
        act(() => useCanvasStore.getState().startConnecting('fill', 'picture'));
        expect(inputs(container)).toEqual([]);
        act(() => useCanvasStore.getState().stopConnecting());
    });

    it('inside a group, a picture wire from the Inputs panel opens no hidden input either: the group\'s port says it is a picture', () => {
        const group: Kind = { id: 'group.pics', dir: null, patch: true, in: [{ name: 'photo', flow: 'value', type: 'picture', inside: ['gen.image'] }, { name: 'rate', flow: 'value', type: 'number', inside: ['gen.take'] }], out: [] };
        KINDS.set(group.id, group);
        try {
            const { container } = card(['node gen picture.codex', 'node box group.pics'], undefined, 'gen');
            const nodes = new Map(useGraphStore.getState().nodes);
            nodes.set('box/__in', { id: 'box/__in', type: 'input-panel', category: 'routing', position: { x: 0, y: 0 }, data: { portLabels: { photo: 'photo', rate: 'rate' } }, ports: [], parentId: 'box', childIds: [], specialNodes: [] });
            act(() => useGraphStore.setState({ nodes }));
            act(() => useCanvasStore.getState().startConnecting('box/__in', 'photo'));
            expect(inputs(container)).toEqual([]);
            act(() => useCanvasStore.getState().stopConnecting());
            // A number from the panel: the hidden inputs open, as for any wire that is not a picture.
            act(() => useCanvasStore.getState().startConnecting('box/__in', 'rate'));
            expect(inputs(container)).toContain('take');
            act(() => useCanvasStore.getState().stopConnecting());
        } finally {
            KINDS.delete(group.id);
        }
    });

    it('a Photo does not open its file socket for a picture wire either: it takes bytes', () => {
        const photoInputs = (container: HTMLElement) => [...container.querySelectorAll<HTMLElement>('.oj-port[data-node-id="photo"][data-port-id="file"]')];
        const { container } = card(['node photo picture.file', 'node other picture.file', 'node lfo ctl.lfo'], undefined, 'photo');
        act(() => useCanvasStore.getState().startConnecting('other', 'picture'));
        expect(photoInputs(container)).toHaveLength(0);
        act(() => useCanvasStore.getState().stopConnecting());
        act(() => useCanvasStore.getState().startConnecting('lfo', 'value'));
        expect(photoInputs(container)).toHaveLength(1);
        act(() => useCanvasStore.getState().stopConnecting());
    });
});

describe('the cables of two keyboards into one instrument', () => {
    it('are two, with the wheel of the one in the cable its notes are in', () => {
        const { container } = card(['node one midi.in name="One"', 'node two midi.in name="Two"', 'node mix note.mix', 'node synth audio.poly', 'node lfo ctl.lfo',
            'wire one.notes -> mix.a', 'wire two.notes -> mix.b', 'wire mix.notes -> synth.notes', 'wire one.bend -> synth.bend', 'wire lfo.value -> synth.level'], undefined, 'synth');
        const goesIn = (port: string) => container.querySelector<HTMLElement>(`[data-node-id="synth"][data-port-id="${port}"][data-goes-in]`)?.dataset.goesIn;
        expect(goesIn('bend')).toBe('notes');
        expect(goesIn('level')).toBeUndefined();
    });
});
