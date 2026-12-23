/**
 * A looper on the core: its face has a ring for each layer, a press on which is
 * an edit of its `mute<n>` input, and one pedal, and "Pause loopers" fires `pause` on every
 * looper and `play` on the ones held.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CoreFace } from '../../components/Nodes/CoreFace';
import { CoreLivePanel } from '../../components/Nodes/CoreLiveFaces';
import { manifestForDynamic } from '../../engine/manifest';
import { useGraphStore } from '../../store/graphStore';
import { useCoreRuntime } from '../coreRuntime';
import { CoreValueHub } from '../coreValues';
import { heldLoopers, loopersIn, readAllInsides, toggleLoopers, unreadInsides } from '../coreLoopers';
import { CORE_PLUGIN_PREFIX, emptyOverlay, genericDefinition, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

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

function attach(model: CoreModel) {
    values = new Map();
    const listeners = new Set<(ref: string, value: string) => void>();
    say = (ref, value) => {
        values.set(ref, value);
        for (const listener of listeners) listener(ref, value);
    };
    const session = {
        values,
        patch: model.patch,
        kinds: KINDS,
        on: (_event: string, listener: (ref: string, value: string) => void) => {
            listeners.add(listener);
            return () => listeners.delete(listener);
        },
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
    useCoreRuntime.setState({ hub, binding: { session } as never, status: 'live' });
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
    frames.length = 0;
    useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
});

describe('the looper face on the core', () => {
    const model = modelOf(['node loop audio.looper mute2=1', 'node pad ctl.lfo', 'node wired audio.looper', 'wire pad.value -> wired.mute1']);
    const nodes = projectGraph(model, emptyOverlay()).nodes;
    const layers = () => screen.queryAllByRole('button', { name: /^Layer/ }).map((ring) => ring.getAttribute('aria-label'));

    it('has a ring for each layer, and a press on it is an edit of its mute', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        expect(layers()).toEqual([]);
        tell({ 'loop.layers': '3', 'loop.state': '3' });
        expect(layers()).toEqual(['Layer 1', 'Layer 2, muted', 'Layer 3']);
        fireEvent.click(screen.getByRole('button', { name: 'Layer 2, muted' }));
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute2: 0 });
        fireEvent.keyDown(screen.getByRole('button', { name: 'Layer 3' }), { key: 'Enter' });
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute3: 1 });
    });

    it('leaves a layer that a wire mutes to the wire', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('wired')!} />);
        tell({ 'wired.layers': '1', 'wired.state': '3', 'pad.value': '1' });
        fireEvent.click(screen.getByRole('button', { name: 'Layer 1, muted, by pad.value' }));
        expect(updateNodeData).not.toHaveBeenCalled();
        expect(screen.getByRole('button', { name: 'wired: Silence every layer' })).toBeDisabled();
    });

    it('silences every layer in one edit, and lets them all be heard again', () => {
        attach(model);
        const { rerender } = render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        expect(screen.getByRole('button', { name: 'loop: Silence every layer' })).toBeDisabled();
        tell({ 'loop.layers': '2' });
        fireEvent.click(screen.getByRole('button', { name: 'loop: Silence every layer' }));
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute1: 1, mute2: 1 });
        rerender(<CoreLivePanel kind="audio.looper" node={projectGraph(modelOf(['node loop audio.looper mute1=1 mute2=1']), emptyOverlay()).nodes.get('loop')!} />);
        fireEvent.click(screen.getByRole('button', { name: 'loop: Hear every layer' }));
        expect(updateNodeData).toHaveBeenLastCalledWith('loop', { mute1: 0, mute2: 0 });
    });

    it('fires the one pedal as the finger comes down, and says what it does next', () => {
        attach(model);
        render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
        const pedal = screen.getByRole('button', { name: 'loop: Record a loop' });
        fireEvent.pointerDown(pedal, { button: 0 });
        fireEvent.click(pedal, { detail: 1 });
        expect(fire.mock.calls).toEqual([['loop.press']]);
        for (const [state, says] of [['1', 'Waiting for the beat'], ['2', 'Close the loop'], ['3', 'Record a layer'], ['4', 'Keep it and play on'], ['5', 'Play the loop'], ['6', 'Play the loop']]) {
            tell({ 'loop.state': state! });
            expect(pedal.getAttribute('aria-label')).toBe(`loop: ${says}`);
        }
    });

    it('clears only when held', () => {
        vi.useFakeTimers();
        try {
            attach(model);
            render(<CoreLivePanel kind="audio.looper" node={nodes.get('loop')!} />);
            tell({ 'loop.layers': '1', 'loop.state': '3' });
            const clear = screen.getByRole('button', { name: 'loop: Hold to clear' });
            fireEvent.pointerDown(clear, { button: 0 });
            vi.advanceTimersByTime(300);
            fireEvent.pointerUp(clear);
            fireEvent.click(clear, { detail: 1 });
            vi.advanceTimersByTime(1000);
            expect(fire).not.toHaveBeenCalled();
            fireEvent.pointerDown(clear, { button: 0 });
            act(() => void vi.advanceTimersByTime(600));
            expect(fire.mock.calls).toEqual([['loop.clear']]);
        } finally {
            vi.useRealTimers();
        }
    });

    it('has its dials below, and no second buttons', () => {
        attach(model);
        const kind = KINDS.get('audio.looper')!;
        render(<CoreFace node={nodes.get('loop')!} manifest={manifestForDynamic(`${CORE_PLUGIN_PREFIX}${kind.id}`, genericDefinition(kind))} kind={kind} />);
        expect(screen.getAllByRole('slider')).toHaveLength(3);
        expect(screen.queryByRole('button', { name: /fire/ })).toBeNull();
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
